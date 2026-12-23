import { Offer, Order, Rider, Event } from "./schema"
import { dispatchOrder } from "./dispatch"

const SWEEP_MS = 2000

// idempotent: only the call that flips PENDING -> EXPIRED releases the slot
export async function expireOffer(offerId: string){
    const offer = await Offer.findOneAndUpdate(
        { _id: offerId, status: "PENDING", $expr: { $lte: ["$expiresAt", "$$NOW"] } },
        { status: "EXPIRED" },
        { new: true }
    )
    if(!offer) return false

    // ponytail: two writes, a crash between them leaks a slot; add a reconciler if it matters
    await Rider.updateOne({ _id: offer.riderId }, { $inc: { active: -1 } })
    await Event.create({ orderId: offer.orderId, type: "OFFER_EXPIRED", data: { riderId: offer.riderId } })
    await dispatchOrder(offer.orderId.toString())
    return true
}

async function sweep(){

    // 1. offers past their expiry
    const due = await Offer.find({
        status: "PENDING",
        $expr: { $lte: ["$expiresAt", "$$NOW"] }
    }).select("_id")

    for(const offer of due){
        await expireOffer(offer.id).catch((e) => console.error("expire failed:", e))
    }

    // 2. orders still waiting for a rider, oldest first
    // skip the whole pass if no rider has a free slot
    const anyFree = await Rider.exists({ online: true, $expr: { $lt: ["$active", "$capacity"] } })
    if(!anyFree) return

    // ponytail: tries every waiting order each tick; batch or cap it if throughput matters
    const waiting = await Order.find({ status: "ACCEPTED", riderId: null }).sort({ createdAt: 1 })
    for(const order of waiting){
        await dispatchOrder(order.id).catch((e) => console.error("dispatch failed:", e))
    }
}

let running = false

export function startSweeper(){
    setInterval(async () => {
        if(running) return   // don't overlap
        running = true
        try{
            await sweep()
        }catch(e){
            console.error("sweep failed:", e)
        }finally{
            running = false
        }
    }, SWEEP_MS)
}