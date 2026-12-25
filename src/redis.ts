import Redis from "ioredis"

export const redis = new Redis(process.env.REDIS_URL!, {
    maxRetriesPerRequest: null,   // commands wait while Redis reconnects
    keyPrefix: process.env.REDIS_PREFIX || ""   // lets a load test run beside the live data
})

redis.on("error", (e) => console.error("redis error:", e.message))

export const GEO_KEY = "riders:geo"
export const SEEN_KEY = "riders:seen"
// exists while a rider may have an offer waiting (Mongo stays the truth)
export const offerFlag = (riderId: string) => "riders:offer:" + riderId

// pipeline().exec() doesn't throw when a command fails; this does
export async function execOrThrow(p: ReturnType<typeof redis.pipeline>){
    const results = await p.exec()
    const failed = results?.find(([err]) => err)
    if(failed) throw failed[0]
    return results!.map(([, value]) => value)
}