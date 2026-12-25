import { test, expect } from "bun:test"
import { pay, until } from "./pay"
import { etaSeconds, haversineKm, SPEED_KMH } from "../src/geo"

const BASE = process.env.BASE_URL || "http://localhost:3000"
const run = Date.now().toString(36)

// ---------- ETA maths (no server needed) ----------
const restaurant = { lat: 0, lng: 0 }
const customer = { lat: 0.09, lng: 0 }          // about 10 km north of the restaurant
const rider = { lat: 0.09, lng: 0.09 }          // about 10 km east of the customer
const secs = (km: number) => Math.ceil(km / SPEED_KMH * 3600)

test("haversine: one degree of latitude is about 111 km", () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 0)
})

test("before pickup the ETA includes the leg to the restaurant", () => {
    const expected = secs(haversineKm(rider, restaurant) + haversineKm(restaurant, customer))
    for(const status of ["PLACED", "ACCEPTED", "READY"]){
        expect(etaSeconds(status, rider, restaurant, customer)).toBe(expected)
    }
})

test("after pickup the ETA is rider -> customer only", () => {
    expect(etaSeconds("PICKED_UP", rider, restaurant, customer)).toBe(secs(haversineKm(rider, customer)))
    expect(etaSeconds("PICKED_UP", rider, restaurant, customer)!)
        .toBeLessThan(etaSeconds("READY", rider, restaurant, customer)!)
})

test("delivered is 0 and cancelled is null", () => {
    expect(etaSeconds("DELIVERED", rider, restaurant, customer)).toBe(0)
    expect(etaSeconds("CANCELLED", rider, restaurant, customer)).toBeNull()
})

// ---------- the stream (needs the server running) ----------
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

// reads the next "data:" event from the stream; returns null when the stream ends
async function nextEvent(reader: {read(): Promise<{value?: Uint8Array, done: boolean}>},buf:{text:string}){
    const decoder = new TextDecoder()
    while(true){
        const i = buf.text.indexOf("\n\n")
        if(i !== -1){
            const block = buf.text.slice(0, i)
            buf.text = buf.text.slice(i + 2)
            const line = block.split("\n").find((l) => l.startsWith("data: "))
            if(line) return JSON.parse(line.slice(6))
            continue   // a comment such as ": connected" or ": ping"
        }
        const { value, done } = await reader.read()
        if(done) return null
        buf.text += decoder.decode(value, { stream: true })
    }
}

test("track: streams status, rider location and a shrinking ETA, then closes on delivery", async () => {
    const lat = Math.random() * 100 - 50
    const lng = Math.random() * 300 - 150

    const cust = await register("customer", "trk-cust")
    const other = await register("customer", "trk-other")
    const rest = await register("restaurant", "trk-rest")
    const tokR = await register("rider", "trk-rider")

    const restaurantId = (await api("POST", "/api/restaurants", rest, { name: "Track Kitchen " + run, loc: { lat, lng } })).data._id
    const ridR = (await api("GET", "/api/riders/me", tokR)).data._id
    await api("POST", `/api/riders/${ridR}/location`, tokR, { lat: lat + 0.02, lng })

    const order = (await api("POST", "/api/orders", cust, {
        restaurantId,
        items: [{ name: "Pizza", price: 25000, qty: 1 }],
        deliveryLoc: { lat: lat + 0.04, lng }
    })).data
    await pay(order)
    await api("POST", `/api/orders/${order.id}/status`, rest, { status: "ACCEPTED" })
    await api("POST", `/api/orders/${order.id}/status`, rest, { status: "READY" })
    const offer = await until("the offer", async () => (await api("GET", `/api/riders/${ridR}/offers`, tokR)).data.offers[0])
    await api("POST", `/api/riders/${ridR}/offers/${offer.offer_id}/accept`, tokR, {})

    // someone else's order is a plain 403, not a stream
    const denied = await fetch(`${BASE}/api/orders/${order._id}/track`, { headers: { Authorization: "Bearer " + other } })
    expect(denied.status).toBe(403)

    const res = await fetch(`${BASE}/api/orders/${order._id}/track`, { headers: { Authorization: "Bearer " + cust } })
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    const reader = res.body!.getReader()
    const buf = { text: "" }

    const first = await nextEvent(reader, buf)
    expect(first.status).toBe("READY")
    expect(first.riderLocation).not.toBeNull()
    expect(first.etaSeconds).toBeGreaterThan(0)

    // the rider moves closer to the restaurant: the next event has a smaller ETA
    await api("POST", `/api/riders/${ridR}/location`, tokR, { lat: lat + 0.005, lng })
    const closer = await nextEvent(reader, buf)
    expect(closer.etaSeconds).toBeLessThan(first.etaSeconds)

    await api("POST", `/api/orders/${order._id}/status`, tokR, { status: "PICKED_UP" })
    await api("POST", `/api/orders/${order._id}/status`, tokR, { status: "DELIVERED" })

    // read until the stream closes itself; the last event must be DELIVERED with ETA 0
    let last = closer
    while(true){
        const ev = await nextEvent(reader, buf)
        if(ev === null) break
        last = ev
    }
    expect(last.status).toBe("DELIVERED")
    expect(last.etaSeconds).toBe(0)
}, 60000)