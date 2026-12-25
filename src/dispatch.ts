import mongoose from "mongoose"
import { Order, Rider, Offer, Event } from "./schema"
import { redis, GEO_KEY, offerFlag, execOrThrow } from "./redis"
import { getRestaurant } from "./access"

export const OFFER_SECONDS = 30
// a rider who missed or declined this order can be asked again after this long
const REASK_MS = 2 * 60_000
// an accept writes the offer first and the order right after: give it this long before asking again
const ACCEPT_MS = 60_000
const MAX_KM = 15

// closest first
async function ridersNear(restaurantId: string){
    const restaurant = await getRestaurant(restaurantId)
    if(!restaurant) return []
    return await redis.geosearch(
        GEO_KEY, "FROMLONLAT", restaurant.loc.lng, restaurant.loc.lat,
        "BYRADIUS", MAX_KM, "km", "ASC", "WITHDIST"
    ) as unknown as [string, string][]
}

// Finds riders for a batch of READY orders, oldest first. Called by the queue worker and the sweeper,
// never by a request. Returns how many offers were sent; the sweeper retries the rest.
async function match(orderIds: string[]){

    const orders = await Order.find({ _id: { $in: orderIds }, status: "READY", riderId: null })
        .sort({ createdAt: 1 }).select("restaurantId").lean()
    if(orders.length === 0) return 0

    // ponytail: loads every free rider (fine for hundreds); filter by area first with thousands
    const [offers, free] = await Promise.all([
        Offer.find({ orderId: { $in: orders.map((o) => o._id) } }).select("orderId riderId status createdAt").lean(),
        Rider.find({ online: true, $expr: { $lt: ["$active", "$capacity"] } }).select("active capacity").lean()
    ])
    if(free.length === 0) return 0

    const near = new Map<string, [string, string][]>()
    await Promise.all([...new Set(orders.map((o) => o.restaurantId.toString()))].map(async (id) => {
        near.set(id, await ridersNear(id))
    }))

    // 1. plan in memory, so orders in one batch don't fight over the same rider
    const riders = new Map(free.map((r) => [r._id.toString(), { active: r.active, capacity: r.capacity }]))
    const plan: { offerId: mongoose.Types.ObjectId, orderId: mongoose.Types.ObjectId, riderId: string, km: number }[] = []
    for(const order of orders){
        const mine = offers.filter((o) => o.orderId.equals(order._id))
            .map((o) => ({ riderId: o.riderId.toString(), status: o.status, age: Date.now() - (o as any).createdAt.getTime() }))
        // an offer is already out, or was accepted a moment ago
        if(mine.some((o) => o.status === "PENDING" || (o.status === "ACCEPTED" && o.age < ACCEPT_MS))) continue

        // riders asked recently for this order are skipped, so the next one gets a turn
        const tried = new Set(mine.filter((o) => o.age < REASK_MS).map((o) => o.riderId))
        let best: { riderId: string, km: number, active: number } | null = null
        for(const [riderId, dist] of near.get(order.restaurantId.toString())!){
            const rider = riders.get(riderId)
            if(!rider || rider.active >= rider.capacity || tried.has(riderId)) continue
            // closest first (to 0.1 km), then fewest active orders
            const km = Number(dist)
            if(best && Math.round(km * 10) > Math.round(best.km * 10)) break
            if(!best || rider.active < best.active) best = { riderId, km, active: rider.active }
        }
        if(!best) continue
        riders.get(best.riderId)!.active++
        plan.push({ offerId: new mongoose.Types.ObjectId(), orderId: order._id, riderId: best.riderId, km: best.km })
    }

    // 2. reserve each slot atomically: the database has the last word, not the plan.
    //    0 modified = the rider filled up or went offline since we looked
    const release = (riderId: string) => Rider.updateOne({ _id: riderId }, { $inc: { active: -1 } })
    const tries = await Promise.allSettled(plan.map((p) => Rider.updateOne(
        { _id: p.riderId, online: true, $expr: { $lt: ["$active", "$capacity"] } },
        { $inc: { active: 1 } }
    )))
    const reserved = plan.filter((_, i) => {
        const t = tries[i]!
        return t.status === "fulfilled" && t.value.modifiedCount === 1
    })
    if(reserved.length === 0) return 0

    // 3. send the offers. The unique index refuses a second pending offer for an order
    let sent = reserved
    try{
        // flag first: a rider's poll only reads Mongo while this flag exists
        const flags = redis.pipeline()
        for(const p of reserved) flags.set(offerFlag(p.riderId), "1", "EX", OFFER_SECONDS + 10)
        await execOrThrow(flags)
        await Offer.insertMany(reserved.map((p) => ({
            _id: p.offerId, orderId: p.orderId, riderId: p.riderId,
            expiresAt: new Date(Date.now() + OFFER_SECONDS * 1000)
        })), { ordered: false })
    }catch(e: any){
        // keep what was stored, give the other slots back
        const stored = new Set((await Offer.find({ _id: { $in: reserved.map((p) => p.offerId) } }).select("_id").lean())
            .map((o) => o._id.toString()))
        sent = reserved.filter((p) => stored.has(p.offerId.toString()))
        await Promise.all(reserved.filter((p) => !stored.has(p.offerId.toString())).map((p) => release(p.riderId)))
        if(e.code !== 11000) console.error("sending offers failed:", e)
    }

    await Event.insertMany(sent.map((p) => ({
        orderId: p.orderId, type: "OFFER_SENT", data: { riderId: p.riderId, km: p.km }
    })))
    return sent.length
}

// one batch at a time in this process. Several servers would still be safe (step 2 and the index), only less efficient
let last: Promise<unknown> = Promise.resolve()

export function dispatchOrders(orderIds: string[]): Promise<number>{
    const run = last.then(() => match(orderIds))
    last = run.catch(() => {})
    return run
}
