import { Order } from "./schema"
import { redis, GEO_KEY } from "./redis"
import type { Point } from "./geo"

export type Snapshot = { status: string, riderId: string | null, riderLocation: Point | null }
type Listener = (s: Snapshot) => void

// One shared loop for all open streams: each tick is one Mongo query and one Redis call,
// no matter how many customers are watching.
const TICK_MS = 1500
const listeners = new Map<string, Set<Listener>>()
let looping = false

async function read(ids: string[]){
    const orders = await Order.find({ _id: { $in: ids } }).select("status riderId").lean()
    const riderIds = [...new Set(orders.filter((o) => o.riderId).map((o) => o.riderId!.toString()))]
    const pos = riderIds.length ? await redis.geopos(GEO_KEY, ...riderIds) : []
    const where = new Map(riderIds.map((id, i) => [id, pos[i]]))

    return new Map(orders.map((o) => {
        const riderId = o.riderId?.toString() ?? null
        const p = riderId ? where.get(riderId) : null
        const riderLocation = p ? { lat: Number(p[1]), lng: Number(p[0]) } : null   // GEO stores lng first
        return [o._id.toString(), { status: o.status as string, riderId, riderLocation }]
    }))
}

async function loop(){
    if(looping) return
    looping = true
    while(listeners.size > 0){
        await new Promise((r) => setTimeout(r, TICK_MS))
        try{
            const snaps = await read([...listeners.keys()])
            for(const [id, snap] of snaps) listeners.get(id)?.forEach((fn) => fn(snap))
        }catch(e){
            console.error("tracker failed:", e)
        }
    }
    looping = false
}

// calls fn now and then on every tick; returns the function that stops it
export async function watchOrder(orderId: string, fn: Listener){
    const first = (await read([orderId])).get(orderId)
    const set = listeners.get(orderId) ?? new Set<Listener>()
    listeners.set(orderId, set.add(fn))
    if(first) fn(first)
    void loop()

    return () => {
        set.delete(fn)
        if(set.size === 0 && listeners.get(orderId) === set) listeners.delete(orderId)
    }
}
