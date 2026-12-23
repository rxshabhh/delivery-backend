import Redis from "ioredis"

export const redis = new Redis(process.env.REDIS_URL!, {
    maxRetriesPerRequest: null   // BullMQ needs this later
})

redis.on("error", (e) => console.error("redis error:", e.message))

export const GEO_KEY = "riders:geo"
export const SEEN_KEY = "riders:seen"

// pipeline().exec() doesn't throw when a command fails; this does
export async function execOrThrow(p: ReturnType<typeof redis.pipeline>){
    const results = await p.exec()
    const failed = results?.find(([err]) => err)
    if(failed) throw failed[0]
}