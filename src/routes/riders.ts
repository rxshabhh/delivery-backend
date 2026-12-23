import { Router } from "express"
import { Rider } from "../schema"
import { AppError } from "../errors"
import { auth, requireRole } from "../middleware"
import { getRiderFor } from "../access"
import { redis, GEO_KEY, SEEN_KEY, execOrThrow } from "../redis"
import { locationSchema } from "../types/riders"
import mongoose from "mongoose"
import {Offer, Order,Event} from "../schema"
import {dispatchOrder} from "../dispatch"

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


// offers waiting for this rider (not expired, by DB time)
router.get("/:id/offers", auth, requireRole("rider"), async (req, res) => {
    const rider = await getRiderFor(res.locals.user, req.params.id as string)

    const offers = await Offer.find({
        riderId: rider._id,
        status: "PENDING",
        $expr: { $gt: ["$expiresAt", "$$NOW"] }
    })
    res.json(offers)
})

router.post("/:id/offers/:offerId/accept", auth, requireRole("rider"), async (req, res) => {
    const rider = await getRiderFor(res.locals.user, req.params.id as string)
    const offerId = req.params.offerId as string
    if(!mongoose.isValidObjectId(offerId)){
        throw new AppError(404,"NOT_FOUND","Offer not found")
    }

    // one conditional update: still pending, still mine, not expired by DB time
    const offer = await Offer.findOneAndUpdate(
        { _id: offerId, riderId: rider._id, status: "PENDING", $expr: { $gt: ["$expiresAt", "$$NOW"] } },
        { status: "ACCEPTED" },
        { new: true }
    )
    if(!offer){
        throw new AppError(409,"CONFLICT","Offer expired or no longer available")
    }

    // give the order to this rider (only if it is still open and unassigned)
    const assigned = await Order.updateOne(
        { _id: offer.orderId, status: { $in: ["ACCEPTED", "READY"] }, riderId: null },
        { riderId: rider._id }
    )
    if(assigned.modifiedCount === 0){
        // order was cancelled or taken meanwhile: give the slot back
        await Rider.updateOne({ _id: rider._id }, { $inc: { active: -1 } })
        throw new AppError(409,"CONFLICT","Order is no longer available")
    }

    await Event.create({ orderId: offer.orderId, type: "OFFER_ACCEPTED", data: { riderId: rider.id } })
    res.json(offer)
})

router.post("/:id/offers/:offerId/decline", auth, requireRole("rider"), async (req, res) => {
    const rider = await getRiderFor(res.locals.user, req.params.id as string)
    const offerId = req.params.offerId as string
    if(!mongoose.isValidObjectId(offerId)){
        throw new AppError(404,"NOT_FOUND","Offer not found")
    }

    // only the first decline wins, so the slot is released once
    const offer = await Offer.findOneAndUpdate(
        { _id: offerId, riderId: rider._id, status: "PENDING" },
        { status: "DECLINED" },
        { new: true }
    )
    if(!offer){
        throw new AppError(409,"CONFLICT","Offer is no longer pending")
    }

    await Rider.updateOne({ _id: rider._id }, { $inc: { active: -1 } })
    await Event.create({ orderId: offer.orderId, type: "OFFER_DECLINED", data: { riderId: rider.id } })

    // ask the next rider
    await dispatchOrder(offer.orderId.toString()).catch((e) => console.error("dispatch failed:", e))

    res.json(offer)
})


export default router