import express, { Router } from "express"
import crypto from "node:crypto"
import { Order, Event, WebhookEvent } from "../schema"
import { AppError } from "../errors"
import { webhookEnvelopeSchema, paymentDataSchema } from "../types/webhook"

const router = Router()

const TOLERANCE_SECONDS = 300   // reject anything older (or newer) than 5 minutes

router.post("/webhook", express.raw({ type: "*/*" }), async (req, res) => {

    // raw bytes exactly as they were sent
    if(!Buffer.isBuffer(req.body)){
        throw new AppError(400,"BAD_REQUEST","Body must be sent as JSON")
    }
    const rawBody = req.body

    // 1. signature header: t=<unix>,v1=<hex>
    const header = req.headers["x-signature"]
    if(typeof header !== "string"){
        throw new AppError(401,"UNAUTHORIZED","Missing signature")
    }
    const t = /t=(\d+)/.exec(header)?.[1]
    const v1 = /v1=([0-9a-fA-F]+)/.exec(header)?.[1]
    if(!t || !v1){
        throw new AppError(401,"UNAUTHORIZED","Malformed signature")
    }

    // 2. timestamp must be recent
    if(Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SECONDS){
        throw new AppError(401,"UNAUTHORIZED","Timestamp outside the allowed window")
    }

    // 3. recompute the signature over "<t>.<raw body>" and compare in constant time
    const expected = crypto
        .createHmac("sha256", process.env.WEBHOOK_SECRET!)
        .update(`${t}.`)
        .update(rawBody)
        .digest()
    const given = Buffer.from(v1, "hex")
    if(given.length !== expected.length || !crypto.timingSafeEqual(given, expected)){
        throw new AppError(401,"UNAUTHORIZED","Invalid signature")
    }

    // only now do we trust the body
    let json: unknown
    try{
        json = JSON.parse(rawBody.toString("utf8"))
    }catch{
        throw new AppError(400,"BAD_REQUEST","Body is not valid JSON")
    }
    const event = webhookEnvelopeSchema.parse(json)

    if(event.type !== "payment.succeeded"){
        res.json({ received: true, ignored: true })
        return
    }
    const data = paymentDataSchema.parse(event.data)

    // 4. the order must exist and the amount must match exactly
    const order = await Order.findById(data.order_id)
    if(!order){
        throw new AppError(404,"NOT_FOUND","Order not found")
    }
    if(order.total !== data.amount){
        throw new AppError(422,"UNPROCESSABLE","Amount does not match the order total")
    }

    // 5. mark paid (repeating this changes nothing)
    await Order.updateOne({ _id: order._id, paymentStatus: "PENDING" }, { paymentStatus: "PAID" })

    // 6. remember the event id; a repeat hits the unique index and is a no-op
    try{
        await WebhookEvent.create({ eventId: event.id })
    }catch(e: any){
        if(e.code === 11000){
            res.json({ received: true, duplicate: true })
            return
        }
        throw e
    }

    await Event.create({ orderId: order._id, type: "PAYMENT_RECEIVED", data: { eventId: event.id, amount: data.amount } })
    res.json({ received: true })
})

export default router