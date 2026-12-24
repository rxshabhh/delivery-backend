import { Order, Rider, Offer, Event } from "./schema"
import { redis, GEO_KEY, offerFlag } from "./redis"
import { getRestaurant } from "./access"

export const OFFER_SECONDS = 30
// a rider who missed or declined this order can be asked again after this long
const REASK_MS = 2 * 60_000
// an order still needs a rider while the food is cooking AND once it is ready
export const NEEDS_RIDER: ("ACCEPTED" | "READY")[] = ["ACCEPTED", "READY"]
const MAX_KM = 15

// returns "offered" | "waiting" | "skipped"
export async function dispatchOrder(orderId: string){

    const order = await Order.findById(orderId)
    if(!order || !NEEDS_RIDER.some((s) => s === order.status) || order.riderId){
        return "skipped"
    }

    // an offer is already out for this order
    const live = await Offer.exists({ orderId: order._id, status: "PENDING" })
    if(live) return "skipped"

    const restaurant = await getRestaurant(order.restaurantId.toString())
    if(!restaurant) return "skipped"
    const { lat, lng } = restaurant.loc

    // riders asked recently for this order are skipped, so the next one gets a turn
    const tried = (await Offer.distinct("riderId", {
        orderId: order._id,
        createdAt: { $gt: new Date(Date.now() - REASK_MS) }
    })).map(String)

    // one search, closest first: same winner as growing the radius step by step, fewer round trips
    const found = await redis.geosearch(
        GEO_KEY, "FROMLONLAT", lng, lat,
        "BYRADIUS", MAX_KM, "km", "ASC", "WITHDIST"
    ) as unknown as [string, string][]

    const dist = new Map(found.map(([id, d]) => [id, Number(d)]))
    const ids = found.map(([id]) => id).filter((id) => !tried.includes(id))
    if(ids.length === 0) return "waiting"

    const riders = await Rider.find({
        _id: { $in: ids },
        online: true,
        $expr: { $lt: ["$active", "$capacity"] }
    })

    // closest first (to 0.1 km), then fewest active orders
    riders.sort((a, b) =>
        (Math.round(dist.get(a.id)! * 10) - Math.round(dist.get(b.id)! * 10)) || (a.active - b.active)
    )

    for(const rider of riders){

        // reserve one slot atomically; 0 modified = rider just filled up or went offline
        const reserved = await Rider.updateOne(
            { _id: rider._id, online: true, $expr: { $lt: ["$active", "$capacity"] } },
            { $inc: { active: 1 } }
        )
        if(reserved.modifiedCount === 0) continue

        try{
            // flag first: a rider's poll only reads Mongo while this flag exists
            await redis.set(offerFlag(rider.id), "1", "EX", OFFER_SECONDS + 10)
            await Offer.create({
                orderId: order._id,
                riderId: rider._id,
                expiresAt: new Date(Date.now() + OFFER_SECONDS * 1000)
            })
        }catch(e: any){
            // offer not created, so give the slot back
            await Rider.updateOne({ _id: rider._id }, { $inc: { active: -1 } })
            if(e.code === 11000) return "skipped"   // another dispatch already made an offer
            throw e
        }

        await Event.create({
            orderId: order._id,
            type: "OFFER_SENT",
            data: { riderId: rider.id, km: dist.get(rider.id) }
        })
        return "offered"
    }

    return "waiting"
}