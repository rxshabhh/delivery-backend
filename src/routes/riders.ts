import { Router } from "express"
import { Rider } from "../schema"
import { AppError } from "../errors"
import { auth, requireRole } from "../middleware"
import { getRiderFor } from "../access"
import { redis, GEO_KEY, SEEN_KEY, execOrThrow } from "../redis"
import { locationSchema } from "../types/riders"

const router = Router()

// the rider finds their own rider id here
router.get("/me", auth, requireRole("rider"), async (req, res) => {
    const rider = await Rider.findOne({ userId: res.locals.user.id })
    if(!rider){
        throw new AppError(404,"NOT_FOUND","Rider not found")
    }
    res.json(rider)
})

router.post("/:id/online", auth, requireRole("rider"), async (req, res) => {
    const body = locationSchema.parse(req.body)
    const rider = await getRiderFor(res.locals.user, req.params.id as string)

    await Rider.updateOne({ _id: rider._id }, { online: true })
    await execOrThrow(redis.pipeline()
        .geoadd(GEO_KEY, body.lng, body.lat, rider.id)   // GEO takes lng first
        .zadd(SEEN_KEY, Date.now(), rider.id))

    res.json({ online: true })
})

router.post("/:id/location", auth, requireRole("rider"), async (req, res) => {
    const body = locationSchema.parse(req.body)
    const rider = await getRiderFor(res.locals.user, req.params.id as string)

    // not in the seen set = not online
    const seen = await redis.zscore(SEEN_KEY, rider.id)
    if(seen === null){
        throw new AppError(409,"CONFLICT","Go online first")
    }

    await execOrThrow(redis.pipeline()
        .geoadd(GEO_KEY, body.lng, body.lat, rider.id)
        .zadd(SEEN_KEY, Date.now(), rider.id))

    res.json({ ok: true })
})

router.post("/:id/offline", auth, requireRole("rider"), async (req, res) => {
    const rider = await getRiderFor(res.locals.user, req.params.id as string)

    await Rider.updateOne({ _id: rider._id }, { online: false })
    await execOrThrow(redis.pipeline()
        .zrem(GEO_KEY, rider.id)
        .zrem(SEEN_KEY, rider.id))

    // TODO (dispatch step): expire this rider's pending offers and free their slots

    res.json({ online: false })
})

export default router