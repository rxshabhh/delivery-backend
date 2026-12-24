import { Offer, Order, Rider } from "./schema"
import { dispatchOrder, NEEDS_RIDER } from "./dispatch"
import { expireOffer, setRiderOffline } from "./capacity"
import { redis, SEEN_KEY } from "./redis"

const SWEEP_MS = 2000
const SILENT_MS = 60_000
const BATCH = 10

// a few at a time: one slow item must not delay all the others, and the DB is not flooded
async function inBatches<T>(items: T[], fn: (item: T) => Promise<unknown>, label: string){
    for(let i = 0; i < items.length; i += BATCH){
        await Promise.all(items.slice(i, i + BATCH).map((item) =>
            fn(item).catch((e) => console.error(label + " failed:", e))
        ))
    }
}



async function sweep(){

    const silent = await redis.zrangebyscore(SEEN_KEY,0,Date.now()-SILENT_MS)
    await inBatches(silent, (id) => setRiderOffline(id), "offline")

    // 1. offers past their expiry
    const due = await Offer.find({
        status: "PENDING",
        $expr: { $lte: ["$expiresAt", "$$NOW"] }
    }).select("_id")

    await inBatches(due, (offer) => expireOffer(offer.id, "timeout"), "expire")

    // 2. orders still waiting for a rider, oldest first
    const waiting = await Order.find({ status: { $in: NEEDS_RIDER }, riderId: null }).sort({ createdAt: 1 }).select("_id")
    for(let i = 0; i < waiting.length; i += BATCH){
        // stop as soon as no rider has a free slot, the next tick continues
        const anyFree = await Rider.exists({ online: true, $expr: { $lt: ["$active", "$capacity"] } })
        if(!anyFree) return

        await inBatches(waiting.slice(i, i + BATCH), (order) => dispatchOrder(order.id), "dispatch")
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