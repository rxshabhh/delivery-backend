import { test, expect, beforeAll, afterAll } from "bun:test"

const BASE = process.env.BASE_URL || "http://localhost:3000"
const run = Date.now().toString(36)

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

// each run uses its own random spot on the map so riders from older runs can't be candidates
const lat = Math.random() * 100 - 50
const lng = Math.random() * 300 - 150

let cust = "", rest = "", tokA = "", ridA = "", restaurantId = ""
const orderIds: string[] = []

beforeAll(async () => {
    cust = await register("customer", "race-cust")
    rest = await register("restaurant", "race-rest")
    tokA = await register("rider", "race-rider")

    restaurantId = (await api("POST", "/api/restaurants", rest, {
        name: "Race Kitchen " + run, loc: { lat, lng }
    })).data._id

    ridA = (await api("GET", "/api/riders/me", tokA)).data._id
    await api("POST", `/api/riders/${ridA}/online`, tokA, { lat: lat + 0.001, lng: lng + 0.001 })
},30000)

afterAll(async () => {
    // cancel everything so the rider's slots come back; one at a time, and never fail the run on cleanup
    for(const id of orderIds){
        try {
            await api("POST", `/api/orders/${id}/status`, cust, { status: "CANCELLED" })
        } catch(e) {
            console.warn("cleanup failed for", id)
        }
    }
}, 60000)

async function placeOrder(){
    const o = await api("POST", "/api/orders", cust, {
        restaurantId,
        items: [{ name: "Pizza", price: 25000, qty: 1 }],
        deliveryLoc: { lat: lat + 0.01, lng: lng + 0.01 }
    })
    orderIds.push(o.data._id)
    return o.data._id as string
}

test("50 simultaneous accepts of one offer: exactly one wins", async () => {
    const id = await placeOrder()
    await api("POST", `/api/orders/${id}/status`, rest, { status: "ACCEPTED" })

    const offers = (await api("GET", `/api/riders/${ridA}/offers`, tokA)).data
    expect(offers.length).toBe(1)

    const results = await Promise.all(
        Array.from({ length: 50 }, () =>
            api("POST", `/api/riders/${ridA}/offers/${offers[0]._id}/accept`, tokA, {})
        )
    )

    const wins = results.filter((r) => r.status === 200).length
    const losses = results.filter((r) => r.status === 409).length
    expect(wins).toBe(1)
    expect(losses).toBe(49)

    const order = (await api("GET", `/api/orders/${id}`, cust)).data
    expect(order.riderId).toBe(ridA)
    expect((await api("GET", "/api/riders/me", tokA)).data.active).toBe(1)
}, 30000)

test("20 orders accepted at once, one rider with capacity 2: never more than 2", async () => {
    // the rider already holds 1 slot from the test above, so only 1 more can be offered
    const before = (await api("GET", "/api/riders/me", tokA)).data
    const free = before.capacity - before.active

    const ids = await Promise.all(Array.from({ length: 20 }, () => placeOrder()))
    await Promise.all(ids.map((id) => api("POST", `/api/orders/${id}/status`, rest, { status: "ACCEPTED" })))

    const after = (await api("GET", "/api/riders/me", tokA)).data
    const offers = (await api("GET", `/api/riders/${ridA}/offers`, tokA)).data

    expect(after.active).toBeLessThanOrEqual(after.capacity)
    expect(after.active).toBe(before.active + free)
    expect(offers.length).toBe(free)
}, 30000)