import { test, expect, beforeAll } from "bun:test"
import { createHmac } from "node:crypto"

const BASE = process.env.BASE_URL || "http://localhost:3000"
const SECRET = process.env.WEBHOOK_SECRET || "whsec_aiopen_r2_test"
const run = Date.now().toString(36)
let n = 0

async function api(method: string, path: string, token?: string, body?: unknown){
    const res = await fetch(BASE + path, {
        method,
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: "Bearer " + token } : {})
        },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {})
    })
    const text = await res.text()
    let data: any = text
    try{ data = JSON.parse(text) }catch{}
    return { status: res.status, data }
}

async function register(role: string, label: string){
    const r = await api("POST", "/api/auth/register", undefined, {
        name: label, email: `${label}-${run}@test.dev`, password: "password123", role
    })
    if(r.status !== 201) throw new Error("register failed: " + JSON.stringify(r.data))
    return r.data.token as string
}

let cust = "", restaurantId = ""

beforeAll(async () => {
    cust = await register("customer", "wh-cust")
    const rest = await register("restaurant", "wh-rest")
    restaurantId = (await api("POST", "/api/restaurants", rest, {
        name: "Webhook Kitchen " + run, loc: { lat: 12.97, lng: 77.59 }
    })).data._id
}, 30000)

// one unpaid order worth 50000 paise
async function newOrder(){
    const o = await api("POST", "/api/orders", cust, {
        restaurantId,
        items: [{ name: "Pizza", price: 25000, qty: 2 }],
        deliveryLoc: { lat: 12.98, lng: 77.6 }
    })
    return o.data._id as string
}

const paymentStatus = async (orderId: string) =>
    (await api("GET", `/api/orders/${orderId}`, cust)).data.paymentStatus

const eventBody = (orderId: string, amount: number, id = `evt_${run}_${++n}`) =>
    JSON.stringify({ id, type: "payment.succeeded", data: { order_id: orderId, amount } })

function sign(body: string, t = Math.floor(Date.now() / 1000), secret = SECRET){
    const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")
    return `t=${t},v1=${v1}`
}

function send(body: string, signature?: string){
    return fetch(BASE + "/api/payments/webhook", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(signature ? { "X-Signature": signature } : {})
        },
        body
    })
}

test("valid signature and amount: 200 and the order becomes PAID", async () => {
    const orderId = await newOrder()
    expect(await paymentStatus(orderId)).toBe("PENDING")

    const body = eventBody(orderId, 50000)
    const res = await send(body, sign(body))

    expect(res.status).toBe(200)
    expect(await paymentStatus(orderId)).toBe("PAID")
})

test("tampered body: signed for amount 1, sent with the right amount -> 401, still unpaid", async () => {
    const orderId = await newOrder()
    const id = `evt_${run}_${++n}`

    const signedBody = eventBody(orderId, 1, id)        // what was signed
    const sentBody = eventBody(orderId, 50000, id)      // what an attacker sends instead
    const res = await send(sentBody, sign(signedBody))

    expect(res.status).toBe(401)
    expect(await paymentStatus(orderId)).toBe("PENDING")
})

test("old timestamp: correct signature, 10 minutes old -> 401, still unpaid", async () => {
    const orderId = await newOrder()
    const body = eventBody(orderId, 50000)
    const tenMinutesAgo = Math.floor(Date.now() / 1000) - 600

    const res = await send(body, sign(body, tenMinutesAgo))

    expect(res.status).toBe(401)
    expect(await paymentStatus(orderId)).toBe("PENDING")
})

test("replayed event id: both 200, the second is a no-op duplicate", async () => {
    const orderId = await newOrder()
    const body = eventBody(orderId, 50000)
    const sig = sign(body)

    const first = await send(body, sig)
    const second = await send(body, sig)

    expect(first.status).toBe(200)
    expect(((await first.json()) as {duplicate?: boolean}).duplicate).toBeUndefined()
    expect(second.status).toBe(200)
    expect(((await second.json()) as {duplicate?: boolean}).duplicate).toBe(true)
    expect(await paymentStatus(orderId)).toBe("PAID")
})

test("wrong amount: valid signature, amount differs -> 422, still unpaid", async () => {
    const orderId = await newOrder()
    const body = eventBody(orderId, 49999)

    const res = await send(body, sign(body))

    expect(res.status).toBe(422)
    expect(await paymentStatus(orderId)).toBe("PENDING")
})

test("no signature, garbage signature, wrong secret -> 401 each", async () => {
    const orderId = await newOrder()
    const body = eventBody(orderId, 50000)

    expect((await send(body)).status).toBe(401)
    expect((await send(body, "nonsense")).status).toBe(401)
    expect((await send(body, sign(body, undefined, "whsec_wrong_secret"))).status).toBe(401)
    expect(await paymentStatus(orderId)).toBe("PENDING")
})

test("signature is checked on the raw bytes: pretty-printed JSON still verifies", async () => {
    const orderId = await newOrder()
    // same event, but with newlines and spaces; a re-serialized body would not match this signature
    const body = JSON.stringify(
        { id: `evt_${run}_${++n}`, type: "payment.succeeded", data: { order_id: orderId, amount: 50000 } },
        null, 2
    )

    const res = await send(body, sign(body))

    expect(res.status).toBe(200)
    expect(await paymentStatus(orderId)).toBe("PAID")
})