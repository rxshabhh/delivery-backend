// The exact shapes from the official brief. Needs a server with EVAL_MODE=true.
import { test, expect, beforeAll } from "bun:test"
import { pay, until } from "./pay"

const BASE = process.env.BASE_URL || "http://localhost:3000"
const near = { lat: Math.random() * 100 - 50, lng: Math.random() * 300 - 150 }

async function api(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}){
    const res = await fetch(BASE + path, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...headers },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {})
    })
    return { status: res.status, data: await res.json() as any }
}

let a: any
beforeAll(async () => {
    const r = await api("POST", "/api/eval/actors", undefined, { riders: 2, restaurants: 1, customers: 2, near, rider_capacity: 2 })
    if(r.status !== 200) throw new Error("is EVAL_MODE=true on the server? status " + r.status)
    a = r.data
}, 30000)

const body = () => ({ restaurant_id: a.restaurants[0].id, items: [{ name: "Pizza", price: 25000, quantity: 2 }], delivery_location: { lat: near.lat + 0.02, lng: near.lng } })
const set = (id: string, token: string, status: string) => api("POST", `/api/orders/${id}/status`, token, { status })

test("eval actors: only the documented fields", () => {
    expect(Object.keys(a).sort()).toEqual(["customers", "restaurants", "riders"])
    expect(a.riders.length).toBe(2)
    expect(a.riders[0]).toEqual({ id: expect.any(String), token: expect.any(String), capacity: 2 })
    expect(a.restaurants[0]).toEqual({ id: expect.any(String), token: expect.any(String) })
    expect(a.customers[0]).toEqual({ id: expect.any(String), token: expect.any(String) })
})

test("the whole life of an order with only the calls in the brief", async () => {
    const [near1, far] = a.riders
    const cust = a.customers[0].token, rest = a.restaurants[0].token

    // a ping alone brings a rider online
    expect((await api("POST", `/api/riders/${far.id}/location`, far.token, { lat: near.lat + 0.05, lng: near.lng })).status).toBe(200)
    expect((await api("POST", `/api/riders/${near1.id}/location`, near1.token, { lat: near.lat + 0.005, lng: near.lng })).status).toBe(200)

    // two identical requests at the same time are one order
    const key = { "Idempotency-Key": "contract-" + crypto.randomUUID() }
    const [x, y] = await Promise.all([api("POST", "/api/orders", cust, body(), key), api("POST", "/api/orders", cust, body(), key)])
    expect(x.data.id).toBe(y.data.id)
    expect(x.data).toMatchObject({ status: "PLACED", total: 50000 })
    const id = x.data.id
    expect(typeof id).toBe("string")

    // not paid yet, and illegal jumps
    expect((await set(id, rest, "ACCEPTED")).data.error.code).toBe("PAYMENT_REQUIRED")
    expect((await set(id, rest, "READY")).status).toBe(409)
    await pay(x.data)
    expect((await set(id, rest, "ACCEPTED")).status).toBe(200)

    // no offer before the food is ready
    await new Promise((r) => setTimeout(r, 2500))
    expect((await api("GET", `/api/riders/${near1.id}/offers`, near1.token)).data).toEqual({ offers: [] })
    expect((await set(id, rest, "READY")).status).toBe(200)

    // the nearest rider gets it, the other one doesn't
    const offer = await until("the offer", async () => (await api("GET", `/api/riders/${near1.id}/offers`, near1.token)).data.offers[0])
    expect(offer).toEqual({ offer_id: expect.any(String), order_id: id })
    expect((await api("GET", `/api/riders/${far.id}/offers`, far.token)).data).toEqual({ offers: [] })
    expect((await api("POST", `/api/riders/${far.id}/offers/${offer.offer_id}/accept`, far.token)).status).toBe(409)
    expect((await api("POST", `/api/riders/${near1.id}/offers/${offer.offer_id}/accept`, near1.token)).status).toBe(200)

    expect((await set(id, near1.token, "PICKED_UP")).status).toBe(200)
    expect((await set(id, near1.token, "DELIVERED")).status).toBe(200)
    expect((await api("GET", `/api/orders/${id}`, cust)).data).toMatchObject({ id, status: "DELIVERED", total: 50000 })
}, 60000)

test("an offer nobody answers moves to the next rider, and a late accept gets 409", async () => {
    const [first, second] = a.riders
    const cust = a.customers[1].token, rest = a.restaurants[0].token
    const o = (await api("POST", "/api/orders", cust, body())).data
    await pay(o)
    await set(o.id, rest, "ACCEPTED")
    await set(o.id, rest, "READY")
    const offer = await until("the first offer", async () => (await api("GET", `/api/riders/${first.id}/offers`, first.token)).data.offers[0])
    const next = await until("the second rider's offer", async () => (await api("GET", `/api/riders/${second.id}/offers`, second.token)).data.offers[0], 45_000)
    expect(next.order_id).toBe(o.id)
    expect((await api("POST", `/api/riders/${first.id}/offers/${offer.offer_id}/accept`, first.token)).status).toBe(409)
    expect((await api("POST", `/api/riders/${second.id}/offers/${next.offer_id}/accept`, second.token)).status).toBe(200)
}, 70000)

test("support answers from the real order, also without an order id", async () => {
    const r = await api("POST", "/api/support/ask", a.customers[0].token, { question: "where is my order?" })
    expect(r.status).toBe(200)
    expect(r.data.status).toBe("DELIVERED")
    expect(r.data.answer.toLowerCase()).toContain("deliver")
}, 60000)
