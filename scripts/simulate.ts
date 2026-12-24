// Load simulation: many riders and orders at once, then check the invariants.
//   BASE_URL=https://delivery-backend-yja6.onrender.com bun scripts/simulate.ts
// Options (env): ORDERS=300 RIDERS=100 CUSTOMERS=10 RESTAURANTS=5 SPREAD_S=20 CANCEL_PCT=5 SIM_TOKEN=<exempts the rate limiter>

const BASE = process.env.BASE_URL || "http://localhost:3000"
const N_ORDERS = Number(process.env.ORDERS || 300)
const N_RIDERS = Number(process.env.RIDERS || 100)
const N_CUSTOMERS = Number(process.env.CUSTOMERS || 10)
const N_RESTAURANTS = Number(process.env.RESTAURANTS || 5)
const SPREAD_S = Number(process.env.SPREAD_S || 20)
const CANCEL_PCT = Number(process.env.CANCEL_PCT || 5)
const SIM_TOKEN = process.env.SIM_TOKEN
const MAX_WAIT_S = Number(process.env.MAX_WAIT_S || 120)   // an order not finished by then counts as STUCK
const POLL_MS = Number(process.env.POLL_MS || 2000)   // how often each app asks for news
const CAPACITY = 2
const run = Date.now().toString(36)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const rand = (a: number, b: number) => a + Math.random() * (b - a)

// ---------- http with metrics ----------
const latencies = new Map<string, number[]>()
const statusCounts = new Map<string, number>()

async function api(method: string, path: string, token?: string, body?: unknown, extra: Record<string, string> = {}){
    const label = method + " " + path.replace(/[0-9a-f]{24}/g, ":id")
    const started = performance.now()
    let status = 0
    let data: any = null
    try{
        const res = await fetch(BASE + path, {
            method,
            headers: {
                "Content-Type": "application/json",
                ...(token ? { Authorization: "Bearer " + token } : {}),
                ...(SIM_TOKEN ? { "X-Sim-Token": SIM_TOKEN } : {}),
                ...extra
            },
            body: method === "GET" ? undefined : JSON.stringify(body ?? {})
        })
        status = res.status
        const text = await res.text()
        try{ data = JSON.parse(text) }catch{ data = text }
    }catch(e){
        status = 0 // network error
    }
    const ms = performance.now() - started
    if(!latencies.has(label)) latencies.set(label, [])
    latencies.get(label)!.push(ms)
    const k = `${label} -> ${status}`
    statusCounts.set(k, (statusCounts.get(k) ?? 0) + 1)
    return { status, data }
}

function pct(sorted: number[], p: number){
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!
}

async function pool<T>(items: T[], n: number, fn: (x: T, i: number) => Promise<void>){
    let next = 0
    await Promise.all(Array.from({ length: n }, async () => {
        while(next < items.length){
            const i = next++
            await fn(items[i]!, i)
        }
    }))
}

// ---------- setup ----------
type Rider = { token: string, id: string, maxActive: number }
const customers: string[] = []
const restaurants: { token: string, restaurantId: string }[] = []
const riders: Rider[] = []

async function register(role: string, name: string){
    const r = await api("POST", "/api/auth/register", undefined, { name, email: `${name}-${run}@sim.test`, password: "password123", role })
    if(r.status !== 201) throw new Error(`register ${role} failed: ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`)
    return r.data.token as string
}

async function setup(){
    const idx = (n: number) => Array.from({ length: n }, (_, i) => i)
    await pool(idx(N_CUSTOMERS), 8, async (i) => { customers[i] = await register("customer", "simcust" + i) })
    await pool(idx(N_RESTAURANTS), 8, async (i) => {
        const token = await register("restaurant", "simrest" + i)
        const r = await api("POST", "/api/restaurants", token, { name: "Sim Kitchen " + i, loc: { lat: 12.97 + i * 0.003, lng: 77.59 + i * 0.003 } })
        if(r.status !== 201) throw new Error("restaurant create failed " + r.status)
        restaurants[i] = { token, restaurantId: r.data._id }
    })
    await pool(idx(N_RIDERS), 8, async (i) => {
        const token = await register("rider", "simrider" + i)
        const me = await api("GET", "/api/riders/me", token)
        riders[i] = { token, id: me.data._id, maxActive: 0 }
    })
}

// ---------- rider agents ----------
let stopRiders = false
const riderJobs: Promise<void>[] = []
const winners = new Map<string, Set<string>>()        // order -> riders whose accept succeeded
const searchStarted = new Map<string, number>()       // order -> when the restaurant accepted it
const riderFound = new Map<string, number>()          // order -> when a rider accepted it

// accepted order: wait for READY, pick up, deliver
async function carry(rider: Rider, orderId: string){
    const deadline = Date.now() + MAX_WAIT_S * 1000
    while(Date.now() < deadline){
        const o = await api("GET", `/api/orders/${orderId}`, rider.token)
        if(o.status === 200){
            if(o.data.status === "CANCELLED" || o.data.status === "DELIVERED") return
            if(o.data.status === "READY") break
        }
        await sleep(POLL_MS)
    }
    const pick = await api("POST", `/api/orders/${orderId}/status`, rider.token, { status: "PICKED_UP" })
    if(pick.status !== 200) return // cancelled meanwhile
    await sleep(rand(300, 800))
    await api("POST", `/api/orders/${orderId}/status`, rider.token, { status: "DELIVERED" })
}

async function riderAgent(rider: Rider){
    await api("POST", `/api/riders/${rider.id}/online`, rider.token, { lat: 12.97 + rand(-0.02, 0.02), lng: 77.59 + rand(-0.02, 0.02) })
    let lastPing = Date.now()
    while(!stopRiders){
        const offers = await api("GET", `/api/riders/${rider.id}/offers`, rider.token)
        if(offers.status === 200){
            for(const offer of offers.data){
                const acc = await api("POST", `/api/riders/${rider.id}/offers/${offer._id}/accept`, rider.token)
                if(acc.status === 200){
                    const won = winners.get(offer.orderId) ?? new Set<string>()
                    winners.set(offer.orderId, won.add(rider.id))
                    riderFound.set(offer.orderId, Date.now())
                    riderJobs.push(carry(rider, offer.orderId))
                }
            }
        }
        if(Date.now() - lastPing > 15_000){
            lastPing = Date.now()
            await api("POST", `/api/riders/${rider.id}/location`, rider.token, { lat: 12.97 + rand(-0.02, 0.02), lng: 77.59 + rand(-0.02, 0.02) })
        }
        await sleep(POLL_MS + rand(-300, 300))
    }
}

// watches every rider's active count: it must never go above capacity
async function capacityMonitor(){
    while(!stopRiders){
        await pool(riders, 10, async (r) => {
            const me = await api("GET", "/api/riders/me", r.token)
            if(me.status === 200) r.maxActive = Math.max(r.maxActive, me.data.active)
        })
        await sleep(5000)
    }
}

// ---------- orders ----------
type Result = { id: string, wantCancel: boolean, final: string, ms: number, replayOk: boolean | null }
const results: Result[] = []

async function orderFlow(i: number){
    const cust = customers[i % customers.length]!
    const rest = restaurants[i % restaurants.length]!
    const wantCancel = Math.random() * 100 < CANCEL_PCT
    const body = {
        restaurantId: rest.restaurantId,
        items: [{ name: "Item " + (i % 7), price: 10000 + (i % 5) * 2500, qty: 1 + (i % 3) }],
        deliveryLoc: { lat: 12.97 + rand(-0.02, 0.02), lng: 77.59 + rand(-0.02, 0.02) }
    }
    const key = `sim-${run}-${i}`
    const started = performance.now()

    // the first 10 orders are sent twice with the same key at the same time: must be ONE order
    let replayOk: boolean | null = null
    let placed
    if(i < 10){
        const [a, b] = await Promise.all([
            api("POST", "/api/orders", cust, body, { "Idempotency-Key": key }),
            api("POST", "/api/orders", cust, body, { "Idempotency-Key": key })
        ])
        placed = a.status === 201 || a.status === 200 ? a : b
        const again = await api("POST", "/api/orders", cust, body, { "Idempotency-Key": key })
        const ids = [a, b, again].filter((x) => x.status === 200 || x.status === 201).map((x) => x.data._id)
        replayOk = ids.length >= 1 && ids.every((x) => x === ids[0]) && again.status === 200
    }else{
        placed = await api("POST", "/api/orders", cust, body, { "Idempotency-Key": key })
    }
    if(placed.status !== 201 && placed.status !== 200){
        results.push({ id: "", wantCancel, final: "PLACE_FAILED:" + placed.status, ms: 0, replayOk })
        return
    }
    const id = placed.data._id as string

    searchStarted.set(id, Date.now())
    await api("POST", `/api/orders/${id}/status`, rest.token, { status: "ACCEPTED" })

    if(wantCancel){
        await sleep(rand(200, 1500))
        await api("POST", `/api/orders/${id}/status`, cust, { status: "CANCELLED" })
    }else{
        await sleep(rand(1000, 3000)) // cooking
        await api("POST", `/api/orders/${id}/status`, rest.token, { status: "READY" })
    }

    // wait until the order reaches an end state
    let final = ""
    const deadline = Date.now() + MAX_WAIT_S * 1000
    while(Date.now() < deadline){
        const o = await api("GET", `/api/orders/${id}`, cust)
        if(o.status === 200 && (o.data.status === "DELIVERED" || o.data.status === "CANCELLED")){
            final = o.data.status
            break
        }
        await sleep(POLL_MS)
    }
    results.push({ id, wantCancel, final: final || "STUCK", ms: performance.now() - started, replayOk })
}

// ---------- main ----------
console.log(`target ${BASE}: ${N_ORDERS} orders, ${N_RIDERS} riders, ${N_CUSTOMERS} customers, ${N_RESTAURANTS} restaurants`)
const t0 = Date.now()
await setup()
console.log(`setup done in ${((Date.now() - t0) / 1000).toFixed(1)}s`)

const agents = riders.map((r) => riderAgent(r))
const monitor = capacityMonitor()
await sleep(1500) // let the riders get online

const t1 = Date.now()
await Promise.all(Array.from({ length: N_ORDERS }, async (_, i) => {
    await sleep((i / N_ORDERS) * SPREAD_S * 1000)
    await orderFlow(i)
}))
const orderSeconds = (Date.now() - t1) / 1000
console.log(`all orders finished in ${orderSeconds.toFixed(1)}s`)

// slots held by expired offers come back within about 30s
let leaked = riders.length
for(let k = 0; k < 8 && leaked > 0; k++){
    let n = 0
    await pool(riders, 10, async (r) => {
        const me = await api("GET", "/api/riders/me", r.token)
        if(me.status === 200 && me.data.active !== 0) n++
    })
    leaked = n
    if(leaked > 0) await sleep(2000)
}

stopRiders = true
await Promise.all([...agents, monitor])
await Promise.all(riderJobs)
// sign the riders off, so they don't receive offers they will never answer
await pool(riders, 10, async (r) => { await api("POST", `/api/riders/${r.id}/offline`, r.token) })

// ---------- report ----------
const delivered = results.filter((r) => r.final === "DELIVERED").length
const cancelled = results.filter((r) => r.final === "CANCELLED").length
const wrongEnd = results.filter((r) => (r.wantCancel ? r.final !== "CANCELLED" : r.final !== "DELIVERED"))
const maxActive = Math.max(0, ...riders.map((r) => r.maxActive))
const replays = results.filter((r) => r.replayOk !== null)
const doneMs = results.filter((r) => r.final === "DELIVERED").map((r) => r.ms).sort((a, b) => a - b)

const doubles = [...winners.values()].filter((w) => w.size > 1).length
const waited = [...searchStarted].filter(([id, t]) => (riderFound.get(id) ?? 0) - t > 10_000).length

console.log(`\n${doubles} double assignments, ${waited} orders waited more than 10s for a rider, ${delivered} served`)
console.log("\n=== orders ===")
console.log(`placed ${results.length}/${N_ORDERS}, delivered ${delivered}, cancelled ${cancelled}, wrong end state ${wrongEnd.length}`)
if(doneMs.length) console.log(`order -> delivered: p50 ${(pct(doneMs, 0.5) / 1000).toFixed(1)}s, p95 ${(pct(doneMs, 0.95) / 1000).toFixed(1)}s, max ${(doneMs[doneMs.length - 1]! / 1000).toFixed(1)}s`)
for(const w of wrongEnd.slice(0, 5)) console.log("  wrong:", w.id, "wanted", w.wantCancel ? "CANCELLED" : "DELIVERED", "got", w.final)

console.log("\n=== latency by endpoint (ms) ===")
const rows = [...latencies.entries()].map(([label, arr]) => {
    const s = [...arr].sort((a, b) => a - b)
    return { label, n: s.length, p50: pct(s, 0.5), p95: pct(s, 0.95), p99: pct(s, 0.99) }
}).sort((a, b) => b.n - a.n)
for(const r of rows) console.log(`${r.label.padEnd(46)} n=${String(r.n).padStart(6)}  p50=${r.p50.toFixed(0).padStart(5)}  p95=${r.p95.toFixed(0).padStart(5)}  p99=${r.p99.toFixed(0).padStart(5)}`)

console.log("\n=== unexpected statuses ===")
const bad = [...statusCounts.entries()].filter(([k]) => {
    const s = Number(k.split("-> ")[1])
    return s === 0 || s >= 500 || s === 429
})
if(bad.length === 0) console.log("none (no 5xx, no 429, no network errors)")
for(const [k, n] of bad) console.log(`${n} x ${k}`)

console.log("\n=== checks ===")
const checks: [string, boolean][] = [
    ["every order was placed", results.length === N_ORDERS && results.every((r) => !r.final.startsWith("PLACE_FAILED"))],
    ["no order was won by two riders", doubles === 0],
    ["every order ended DELIVERED or CANCELLED as intended", wrongEnd.length === 0],
    [`no rider ever had more than ${CAPACITY} active orders (max seen ${maxActive})`, maxActive <= CAPACITY],
    ["every rider is back to 0 active orders (no leaked slots)", leaked === 0],
    ["same Idempotency-Key sent 3 times gave one order", replays.length > 0 && replays.every((r) => r.replayOk)],
    ["no 5xx or network errors", bad.filter(([k]) => !k.endsWith("-> 429")).length === 0]
]
for(const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`)
console.log(`\ntotal time ${((Date.now() - t0) / 1000).toFixed(1)}s`)
process.exit(checks.every(([, ok]) => ok) ? 0 : 1)
