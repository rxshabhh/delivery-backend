import { Router } from "express"
import { createHash } from "node:crypto"
import { Order, Event, Rider, IdempotencyKey } from "../schema"
import { AppError } from "../errors"
import { auth, requireRole } from "../middleware"
import { getOrderFor, getRestaurant } from "../access"
import { transitions } from "../transitions"
import { createOrderSchema, updateStatusSchema } from "../types/order"
import { enqueueDispatch } from "../queue"
import { watchOrder, type Snapshot } from "../tracker"
import { closePendingOffers } from "../capacity"
import {etaSeconds, type Point} from "../geo"

const router = Router()

router.post("/", auth, requireRole("customer"), async (req, res) => {
    const body = createOrderSchema.parse(req.body)
    const customerId = res.locals.user.id as string

    // Idempotency-Key: the unique index lets only one request claim a key
    const key = req.header("Idempotency-Key")
    let claimed = false
    if(key){
        if(key.length > 200){
            throw new AppError(400,"VALIDATION_ERROR","Idempotency-Key is too long")
        }
        const bodyHash = createHash("sha256").update(JSON.stringify(body)).digest("hex")
        try{
            await IdempotencyKey.create({ customerId, key, bodyHash })
            claimed = true
        }catch(e: any){
            if(e.code !== 11000) throw e
            let existing = await IdempotencyKey.findOne({ customerId, key })
            // the first request may still be running: wait for its order instead of failing the copy
            for(let i = 0; i < 20 && existing && !existing.orderId && existing.bodyHash === bodyHash; i++){
                await new Promise((r) => setTimeout(r, 300))
                existing = await IdempotencyKey.findOne({ customerId, key })
            }
            if(!existing){
                throw new AppError(409,"CONFLICT","Try again")
            }
            if(existing.bodyHash !== bodyHash){
                throw new AppError(422,"IDEMPOTENCY_MISMATCH","This Idempotency-Key was already used with a different request body")
            }
            if(!existing.orderId){
                throw new AppError(409,"CONFLICT","A request with this Idempotency-Key is still being processed")
            }
            const prior = await Order.findById(existing.orderId)
            res.setHeader("Idempotent-Replayed","true")
            res.status(200).json(prior)
            return
        }
    }

    try{
        const restaurant = await getRestaurant(body.restaurantId)
        if(!restaurant){
            throw new AppError(404,"NOT_FOUND","Restaurant not found")
        }

        // total is computed here, never trusted from the client
        const total = body.items.reduce((sum, item) => sum + item.price * item.qty, 0)

        const order = await Order.create({
            customerId,
            restaurantId: body.restaurantId,
            items: body.items,
            total,
            deliveryLoc: body.deliveryLoc
        })

        // link the key first: from here on a retry finds this order, whatever happens next
        if(claimed){
            await IdempotencyKey.updateOne({ customerId, key }, { orderId: order._id })
            claimed = false
        }
        await Event.create({ orderId: order._id, type: "PLACED", data: { by: customerId } })

        res.status(201).json(order)
    }catch(e){
        // a failed attempt must not burn the key, the client can retry with it
        if(claimed){
            await IdempotencyKey.deleteOne({ customerId, key }).catch(() => {})
        }
        throw e
    }
})

router.get("/:id", auth, async (req, res) => {
    const order = await getOrderFor(res.locals.user, req.params.id as string)
    res.json(order)
})

router.post("/:id/status", auth, async (req, res) => {
    const body = updateStatusSchema.parse(req.body)
    const user = res.locals.user
    const order = await getOrderFor(user, req.params.id as string)

    const allowedRoles = transitions[order.status]?.[body.status]

    if(!allowedRoles){
        throw new AppError(409,"CONFLICT",`Cannot go from ${order.status} to ${body.status}`)
    }
    if(!allowedRoles.includes(user.role)){
        throw new AppError(403,"FORBIDDEN","Your role cannot make this change")
    }

    // the restaurant may only accept an order that the payment webhook marked as paid
    if(body.status === "ACCEPTED" && order.paymentStatus !== "PAID"){
        throw new AppError(409,"PAYMENT_REQUIRED","The order is not paid yet")
    }

    // only updates if the status is still what we just read
    const updated = await Order.findOneAndUpdate(
        { _id: order._id, status: order.status },
        { status: body.status },
        { new: true }
    )
    if(!updated){
        throw new AppError(409,"CONFLICT","Order status changed, try again")
    }

    await Event.create({ orderId: order._id, type: body.status, data: { by: user.id } })

    if(body.status === "CANCELLED" || body.status === "DELIVERED"){
        // the assigned rider's slot comes back (only the call that won the status update gets here)
        if(updated.riderId){
            await Rider.updateOne({ _id: updated.riderId }, { $inc: { active: -1 } })
        }
    }
    if(body.status === "CANCELLED"){
        // an offer still waiting on this order is closed
        await closePendingOffers({ orderId: updated._id }, "order_cancelled")
    }

    // food is ready: the queue worker finds the rider, this request doesn't wait for it
    if(body.status === "READY"){
        await enqueueDispatch(updated.id)
    }

    res.json(updated)
})

router.get("/:id/track", auth, async (req, res) => {
    // ownership first: a bad id or someone else's order gets a normal JSON error
    const order = await getOrderFor(res.locals.user, req.params.id as string)
    const restaurant = await getRestaurant(order.restaurantId.toString())
    if(!restaurant){
        throw new AppError(404,"NOT_FOUND","Restaurant not found")
    }
    const customerLoc = order.deliveryLoc as Point

    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no"
    })
    res.write(": connected\n\n")

    let last = ""
    let closed = false
    let stop = () => {}
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000)
    const end = () => {
        if(closed) return
        closed = true
        clearInterval(heartbeat)
        stop()
        res.end()
    }
    res.on("close", end)

    // sends an event only when something changed
    const onSnapshot = (s: Snapshot) => {
        if(closed) return
        const eta = s.riderLocation
            ? etaSeconds(s.status, s.riderLocation, restaurant.loc, customerLoc)
            : (s.status === "DELIVERED" ? 0 : null)
        const payload = JSON.stringify({ orderId: order.id, ...s, etaSeconds: eta })
        if(payload !== last){
            last = payload
            res.write(`event: update\ndata: ${payload}\n\n`)
        }
        if(s.status === "DELIVERED" || s.status === "CANCELLED") end()
    }

    try{
        stop = await watchOrder(order.id, onSnapshot)
        if(closed) stop()   // it ended while we were subscribing
    }catch(e){
        console.error("track failed:", e)
        end()
    }
})

export default router