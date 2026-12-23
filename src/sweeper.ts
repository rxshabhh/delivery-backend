import { Offer, Order, Rider } from "./schema"
import { dispatchOrder } from "./dispatch"
import { expireOffer, setRiderOffline } from "./capacity"
import { redis, SEEN_KEY } from "./redis"

const SWEEP_MS = 2000
const SILENT_MS = 60_000



async function sweep(){

    const silent = await redis.zrangebyscore(SEEN_KEY,0,Date.now()-SILENT_MS)
    for(const id of silent){
        await setRiderOffline(id).catch((e)=> console.error("offline failed: ",e))
    }
    // 1. offers past their expiry
    const due = await Offer.find({
        status: "PENDING",
        $expr: { $lte: ["$expiresAt", "$$NOW"] }
    }).select("_id")

    for(const offer of due){
        await expireOffer(offer.id,"timeout").catch((e) => console.error("expire failed:", e))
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