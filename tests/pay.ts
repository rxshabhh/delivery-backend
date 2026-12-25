import { createHmac } from "node:crypto"

const BASE = process.env.BASE_URL || "http://localhost:3000"
const SECRET = process.env.WEBHOOK_SECRET || "whsec_aiopen_r2_test"

// acts as the payment provider: signs and sends payment.succeeded for this order
export async function pay(order: { id: string, total: number }){
    const body = JSON.stringify({ id: "evt_" + crypto.randomUUID(), type: "payment.succeeded", data: { order_id: order.id, amount: order.total } })
    const t = Math.floor(Date.now() / 1000)
    const v1 = createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex")
    const res = await fetch(BASE + "/api/payments/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Signature": `t=${t},v1=${v1}` },
        body
    })
    if(res.status !== 200) throw new Error("payment failed: " + res.status)
}

// dispatch runs in the background, so tests wait for its result
export async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 15_000){
    const end = Date.now() + ms
    while(Date.now() < end){
        const v = await fn()
        if(v) return v
        await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error("timed out waiting for: " + what)
}
