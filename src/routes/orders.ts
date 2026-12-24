import { Router } from "express"
import { Order, Restaurant, Event, Rider } from "../schema"
import { AppError } from "../errors"
import { auth, requireRole } from "../middleware"
import { getOrderFor } from "../access"
import { transitions } from "../transitions"
import { createOrderSchema, updateStatusSchema } from "../types/order"
import { dispatchOrder } from "../dispatch"
import { closePendingOffers } from "../capacity"
import {redis, GEO_KEY} from "../redis"
import {etaSeconds, type Point} from "../geo"

const router = Router()

router.post("/", auth, requireRole("customer"), async (req, res) => {
    const body = createOrderSchema.parse(req.body)

    const restaurant = await Restaurant.findById(body.restaurantId)
    if(!restaurant){
        throw new AppError(404,"NOT_FOUND","Restaurant not found")
    }

    // total is computed here, never trusted from the client
    const total = body.items.reduce((sum, item) => sum + item.price * item.qty, 0)

    const order = await Order.create({
        customerId: res.locals.user.id,
        restaurantId: restaurant._id,
        items: body.items,
        total,
        deliveryLoc: body.deliveryLoc
    })

    await Event.create({ orderId: order._id, type: "PLACED", data: { by: res.locals.user.id } })

    res.status(201).json(order)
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
        await dispatchOrder(updated.id).catch((e) => console.error("dispatch failed:", e))
    }

    res.json(updated)
})

const POLL_MS = 2000

router.get("/:id/track", auth, async (req, res) => {
    // ownership first: a bad id or someone else's order gets a normal JSON error
    const order = await getOrderFor(res.locals.user, req.params.id as string)
    const restaurant = await Restaurant.findById(order.restaurantId)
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