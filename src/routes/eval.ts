import { Router } from "express"
import { timingSafeEqual } from "node:crypto"
import { User, Restaurant, Rider } from "../schema"
import { AppError } from "../errors"
import { makeToken } from "./auth"
import { hashPassword } from "../password"

// Only mounted when EVAL_MODE=true. The real contract of this endpoint is unknown (see DECISIONS D17),
// so this is our own version: it makes (or reuses) a fixed set of test actors and returns their tokens.
const router = Router()

const PASSWORD = "eval-password-1"

function checkSim(given: string | undefined){
    const secret = (process.env.SIM_TOKEN ?? "").trim()
    const g = given ?? ""
    if(!secret || g.length !== secret.length || !timingSafeEqual(Buffer.from(g), Buffer.from(secret))){
        throw new AppError(401, "UNAUTHORIZED", "X-Sim-Token required")
    }
}

// find the user by email or create it, same email = same user every time
async function actor(email: string, name: string, role: "customer" | "restaurant" | "rider", passwordHash: string){
    let user = await User.findOne({ email })
    if(!user){
        try{
            user = await User.create({ name, email, passwordHash, role })
        }catch(e: any){
            if(e.code !== 11000) throw e
            user = await User.findOne({ email })
        }
    }
    return user!
}

// run fn over items with at most `n` at a time
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>){
    const out: R[] = new Array(items.length)
    let next = 0
    await Promise.all(Array.from({ length: n }, async () => {
        while(next < items.length){
            const i = next++
            out[i] = await fn(items[i]!)
        }
    }))
    return out
}

router.get("/actors", async (req, res) => {
    checkSim(req.header("x-sim-token"))

    const customers = Math.min(Number(req.query.customers) || 10, 500)
    const restaurants = Math.min(Number(req.query.restaurants) || 5, 100)
    const riders = Math.min(Number(req.query.riders) || 100, 1000)

    const passwordHash = await hashPassword(PASSWORD)
    const idx = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

    const c = await pool(idx(customers), 8, async (i) => {
        const u = await actor(`eval-customer-${i}@eval.local`, `Eval Customer ${i}`, "customer", passwordHash)
        return { id: u.id, email: u.email, password: PASSWORD, token: makeToken(u) }
    })

    const r = await pool(idx(restaurants), 8, async (i) => {
        const u = await actor(`eval-restaurant-${i}@eval.local`, `Eval Restaurant ${i}`, "restaurant", passwordHash)
        let place = await Restaurant.findOne({ ownerId: u._id })
        if(!place){
            // spread around one city centre so riders are within dispatch range
            place = await Restaurant.create({ ownerId: u._id, name: `Eval Kitchen ${i}`, loc: { lat: 12.97 + i * 0.002, lng: 77.59 + i * 0.002 } })
        }
        return { id: u.id, restaurantId: place.id, email: u.email, password: PASSWORD, token: makeToken(u) }
    })

    const d = await pool(idx(riders), 8, async (i) => {
        const u = await actor(`eval-rider-${i}@eval.local`, `Eval Rider ${i}`, "rider", passwordHash)
        let rider = await Rider.findOne({ userId: u._id })
        if(!rider) rider = await Rider.create({ userId: u._id })
        return { id: u.id, riderId: rider.id, email: u.email, password: PASSWORD, token: makeToken(u) }
    })

    res.json({ customers: c, restaurants: r, riders: d })
})

export default router
