import { Offer, Order, Rider } from "./schema"
import { dispatchOrders } from "./dispatch"
import { MAX_BATCH } from "./queue"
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



let lastPing = 0
export function notePing(){ lastPing = Date.now() }

// Redis knows who pinged and when. Skipped when nobody can be online, to spare the free Redis quota.
async function checkPresence(){
    const active = Date.now() - lastPing < 2 * SILENT_MS || await Rider.exists({ online: true })
    if(!active) return

    const cutoff = Date.now() - SILENT_MS
    const silent = await redis.zrangebyscore(SEEN_KEY, 0, cutoff)
    await inBatches(silent, (id) => setRiderOffline(id), "offline")

    // repair the Mongo flag if a ping and the offline step crossed each other
    const seen = await redis.zrangebyscore(SEEN_KEY, cutoff, "+inf")
    if(seen.length) await Rider.updateMany({ _id: { $in: seen }, online: false }, { online: true })
    else await Rider.updateMany({ online: true }, { online: false })
}

async function sweep(){

    await checkPresence()

    // 1. offers past their expiry
    const due = await Offer.find({
        status: "PENDING",
        $expr: { $lte: ["$expiresAt", "$$NOW"] }
    }).select("_id")

    await inBatches(due, (offer) => expireOffer(offer.id, "timeout"), "expire")

    // 2. READY orders still waiting for a rider, oldest first. All of them: old orders that
    //    no rider can reach must not hide newer ones
    if(!(await Rider.exists({ online: true, $expr: { $lt: ["$active", "$capacity"] } }))) return
    const waiting = await Order.find({ status: "READY", riderId: null }).sort({ createdAt: 1 }).select("_id").lean()
    for(let i = 0; i < waiting.length; i += MAX_BATCH){
        await dispatchOrders(waiting.slice(i, i + MAX_BATCH).map((o) => o._id.toString()))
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