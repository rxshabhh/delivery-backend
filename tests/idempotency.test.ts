import { test, expect, beforeAll } from "bun:test"

const BASE = process.env.BASE_URL || "http://localhost:3000"
const run = Date.now().toString(36)

async function api(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}){
    const res = await fetch(BASE + path, {
        method,
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: "Bearer " + token } : {}),
            ...headers
        },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {})
    })
    const text = await res.text()
    let data: any = text
    try{ data = JSON.parse(text) }catch{}
    return { status: res.status, data, headers: res.headers }
}

async function register(role: string, name: string){
    const r = await api("POST", "/api/auth/register", undefined, { name, email: `${name}-${run}@test.com`, password: "password123", role })
    return r.data.token as string
}

let cust = ""
let restaurantId = ""
const order = (qty: number) => ({
    restaurantId,
    items: [{ name: "Pizza", price: 25000, qty }],
    deliveryLoc: { lat: 12.98, lng: 77.6 }
})

beforeAll(async () => {
    cust = await register("customer", "idem-cust")
    const rest = await register("restaurant", "idem-rest")
    restaurantId = (await api("POST", "/api/restaurants", rest, { name: "Idem Kitchen", loc: { lat: 12.97, lng: 77.59 } })).data._id
}, 30000)

test("same key and same body: the same order comes back, marked as a replay", async () => {
    const key = "k-same-" + run
    const a = await api("POST", "/api/orders", cust, order(1), { "Idempotency-Key": key })
    const b = await api("POST", "/api/orders", cust, order(1), { "Idempotency-Key": key })
    expect(a.status).toBe(201)
    expect(b.status).toBe(200)
    expect(b.data._id).toBe(a.data._id)
    expect(b.headers.get("idempotent-replayed")).toBe("true")
})

test("same key, different body: 422", async () => {
    const key = "k-diff-" + run
    const a = await api("POST", "/api/orders", cust, order(1), { "Idempotency-Key": key })
    const b = await api("POST", "/api/orders", cust, order(2), { "Idempotency-Key": key })
    expect(a.status).toBe(201)
    expect(b.status).toBe(422)
    expect(b.data.error.code).toBe("IDEMPOTENCY_MISMATCH")
})

test("10 simultaneous requests with one key create exactly one order", async () => {
    const key = "k-race-" + run
    const rs = await Promise.all(Array.from({ length: 10 }, () => api("POST", "/api/orders", cust, order(1), { "Idempotency-Key": key })))
    const ids = new Set(rs.filter((r) => r.status === 201 || r.status === 200).map((r) => r.data._id))
    expect(ids.size).toBe(1)
    expect(rs.filter((r) => r.status === 201).length).toBe(1)
    // the rest either replayed (200) or were told to retry while the first was in flight (409)
    expect(rs.every((r) => [200, 201, 409].includes(r.status))).toBe(true)
})

test("no key: two identical requests are two orders", async () => {
    const a = await api("POST", "/api/orders", cust, order(1))
    const b = await api("POST", "/api/orders", cust, order(1))
    expect(a.data._id).not.toBe(b.data._id)
})

test("a bad (non-JSON) body is a 400, not a 500", async () => {
    const res = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" })
    expect(res.status).toBe(400)
    expect(((await res.json()) as any).error.code).toBe("BAD_JSON")
})

test("/docs and /openapi.json are served", async () => {
    const spec = await fetch(BASE + "/openapi.json")
    expect(spec.status).toBe(200)
    expect(((await spec.json()) as any).openapi).toBe("3.0.3")
    expect((await fetch(BASE + "/docs")).status).toBe(200)
})
