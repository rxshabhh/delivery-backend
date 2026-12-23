import Redis from "ioredis"

export const redis = new Redis(process.env.REDIS_URL!, {
    maxRetriesPerRequest: null   // BullMQ needs this later
})

redis.on("error", (e) => console.error("redis error:", e.message))