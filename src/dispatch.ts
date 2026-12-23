import { Order, Restaurant, Rider, Offer, Event } from "./schema"
import { redis, GEO_KEY } from "./redis"

export const OFFER_SECONDS = 30
const RADII_KM = [2, 5, 10,15]

// returns "offered" | "waiting" | "skipped"
export async function dispatchOrder(orderId: string){

    const order = await Order.findById(orderId)
    if(!order || order.status !== "ACCEPTED" || order.riderId){
        return "skipped"
    }

    // an offer is already out for this order
    const live = await Offer.exists({ orderId: order._id, status: "PENDING" })
    if(live) return "skipped"

    const restaurant = await Restaurant.findById(order.restaurantId)
    if(!restaurant) return "skipped"
    const { lat, lng } = restaurant.loc as { lat: number, lng: number }

    // riders already asked for this order are not asked again
    const tried = (await Offer.distinct("riderId", { orderId: order._id })).map(String)

    for(const radius of RADII_KM){

        const found = await redis.geosearch(
            GEO_KEY, "FROMLONLAT", lng, lat,
            "BYRADIUS", radius, "km", "ASC", "WITHDIST"
        ) as unknown as [string, string][]

        const dist = new Map(found.map(([id, d]) => [id, Number(d)]))
        const ids = found.map(([id]) => id).filter((id) => !tried.includes(id))
        if(ids.length === 0) continue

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
    }

    return "waiting"
}