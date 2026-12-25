import { Offer, Rider, Event } from "./schema"
import { enqueueDispatch } from "./queue"
import { redis, GEO_KEY, SEEN_KEY, execOrThrow } from "./redis"
import type {Types} from "mongoose"

// idempotent: only the call that flips PENDING -> EXPIRED releases the slot
export async function expireOffer(offerId: string, reason: string){

    const filter: Record<string, unknown> = { _id: offerId, status: "PENDING" }
    // a timeout only counts once expiresAt has passed (DB time); other reasons close it now
    if(reason === "timeout"){
        filter.$expr = { $lte: ["$expiresAt", "$$NOW"] }
    }

    const offer = await Offer.findOneAndUpdate(filter, { status: "EXPIRED" }, { new: true })
    if(!offer) return false

    // ponytail: two writes, a crash between them leaks a slot; add a reconciler if it matters
    await Rider.updateOne({ _id: offer.riderId }, { $inc: { active: -1 } })
    await Event.create({ orderId: offer.orderId, type: "OFFER_EXPIRED", data: { riderId: offer.riderId, reason } })
    await enqueueDispatch(offer.orderId.toString())   // ask the next rider; skips itself if the order is cancelled
    return true
}

// close every pending offer matching the filter (order cancelled, rider offline)
export async function closePendingOffers(filter: { orderId?: Types.ObjectId | string, riderId?: Types.ObjectId | string }, reason: string){
    const offers = await Offer.find({ ...filter, status: "PENDING" }).select("_id")
    for(const offer of offers){
        await expireOffer(offer.id, reason)
    }
}

export async function setRiderOffline(riderId: string){
    // off the map first, so no new search finds this rider
    await execOrThrow(redis.pipeline().zrem(GEO_KEY, riderId).zrem(SEEN_KEY, riderId))
    await Rider.updateOne({ _id: riderId }, { online: false })
    await closePendingOffers({ riderId }, "rider_offline")
}