import { redis } from "./redis"
import { dispatchOrders } from "./dispatch"

// Redis list used as the dispatch queue: requests only push an order id, the worker finds the rider.
// A lost job is not a lost order: the sweeper re-reads waiting orders from Mongo every 2 seconds.
const QUEUE_KEY = "dispatch:queue"
export const MAX_BATCH = 50
const BLOCK_S = 30          // an idle worker asks Redis once per 30 s

export async function enqueueDispatch(orderId: string){
    try{
        await redis.rpush(QUEUE_KEY, orderId)
    }catch(e){
        console.error("enqueue failed, the sweeper will pick it up:", e)
    }
}

export async function startDispatchWorker(){
    const conn = redis.duplicate()   // BLPOP blocks its connection, so it needs its own
    conn.on("error", (e) => console.error("queue redis error:", e.message))

    while(true){
        try{
            const job = await conn.blpop(QUEUE_KEY, BLOCK_S)
            if(!job) continue
            // whatever else is waiting goes into the same batch
            const more = await conn.lpop(QUEUE_KEY, MAX_BATCH - 1) ?? []
            await dispatchOrders([...new Set([job[1], ...more])])
        }catch(e){
            console.error("dispatch worker:", e)
            await new Promise((r) => setTimeout(r, 1000))
        }
    }
}
