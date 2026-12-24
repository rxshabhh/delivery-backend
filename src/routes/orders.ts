import { Router } from "express"
import { createHash } from "node:crypto"
import { Order, Event, Rider, IdempotencyKey } from "../schema"
import { AppError } from "../errors"
import { auth, requireRole } from "../middleware"
import { getOrderFor, getRestaurant } from "../access"
import { transitions } from "../transitions"
import { createOrderSchema, updateStatusSchema } from "../types/order"
import { dispatchOrder } from "../dispatch"
import { closePendingOffers } from "../capacity"
import {redis, GEO_KEY} from "../redis"
import {etaSeconds, type Point} from "../geo"

const DISPATCH_WAIT_MS = 1000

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
            const existing = await IdempotencyKey.findOne({ customerId, key })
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

        await Event.create({ orderId: order._id, type: "PLACED", data: { by: customerId } })
        if(claimed){
            await IdempotencyKey.updateOne({ customerId, key }, { orderId: order._id })
        }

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
        // offers still waiting on this order are closed
        await closePendingOffers({ orderId: updated._id }, "order_" + body.status.toLowerCase())
    }

    // a failed dispatch must not fail the request, the retry loop picks the order up later
    if(body.status === "ACCEPTED"){
        const dispatching = dispatchOrder(updated.id).catch((e) => console.error("dispatch failed:", e))
        // usually the offer is out before we answer; under load the search finishes in the background
        await Promise.race([dispatching, new Promise((r) => setTimeout(r, DISPATCH_WAIT_MS))])
    }

    res.json(updated)
})

const POLL_MS = 2000

router.get("/:id/track", auth, async (req, res) => {
    // ownership first: a bad id or someone else's order gets a normal JSON error
    const order = await getOrderFor(res.locals.user, req.params.id as string)
    const restaurant = await getRestaurant(order.restaurantId.toString())
    if(!restaurant){
        throw new AppError(404,"NOT_FOUND","Restaurant not found")
    }
    const restaurantLoc = restaurant.loc as Point
    const customerLoc = order.deliveryLoc as Point

    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no"
    })
    res.write(": connected\n\n")

    let closed = false
    res.on("close", () => { closed = true })

    let last = ""
    let quiet = 0

    try{
        while(!closed){
            const current = await Order.findById(order._id)
            if(!current) break

            let riderLocation: Point | null = null
            if(current.riderId){
                const pos = await redis.geopos(GEO_KEY, current.riderId.toString())
                if(pos[0]) riderLocation = { lat: Number(pos[0][1]), lng: Number(pos[0][0]) }   // GEO stores lng first
            }

            const eta = riderLocation
                ? etaSeconds(current.status, riderLocation, restaurantLoc, customerLoc)
                : (current.status === "DELIVERED" ? 0 : null)

            const payload = JSON.stringify({
                orderId: current.id,
                status: current.status,
                riderId: current.riderId ?? null,
                riderLocation,
                etaSeconds: eta
            })

            if(payload !== last){
                last = payload
                quiet = 0
                res.write(`event: update\ndata: ${payload}\n\n`)
            }else if(++quiet % 7 === 0){
                res.write(": ping\n\n")   // heartbeat
            }

            if(current.status === "DELIVERED" || current.status === "CANCELLED") break
            await new Promise((r) => setTimeout(r, POLL_MS))
        }
    }catch(e){
        console.error("track failed:", e)
    }finally{
        res.end()
    }
})

export default router