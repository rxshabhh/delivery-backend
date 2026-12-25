import { Router } from "express"
import { randomBytes } from "node:crypto"
import mongoose from "mongoose"
import { User, Restaurant, Rider } from "../schema"
import { actorsSchema } from "../types/eval"
import { hashPassword } from "../password"
import { makeToken } from "./auth"

// Test hook from the brief. Only mounted when EVAL_MODE=true.
const router = Router()

type Role = "customer" | "restaurant" | "rider"

router.post("/actors", async (req, res) => {
    const body = actorsSchema.parse(req.body ?? {})

    // fresh accounts every call, so no old orders or used slots leak into a test run.
    // nobody knows the password: these accounts are used through their token only
    const run = randomBytes(6).toString("hex")
    const passwordHash = await hashPassword(randomBytes(24).toString("hex"))

    const make = (role: Role, n: number) => Array.from({ length: n }, (_, i) => ({
        _id: new mongoose.Types.ObjectId(),
        name: `Eval ${role} ${i + 1}`,
        email: `eval-${role}-${run}-${i + 1}@eval.local`,
        passwordHash,
        role
    }))
    const riderUsers = make("rider", body.riders)
    const owners = make("restaurant", body.restaurants)
    const customers = make("customer", body.customers)

    // a rider goes online with the first location ping, not here
    const riders = riderUsers.map((u) => ({
        _id: new mongoose.Types.ObjectId(), userId: u._id, capacity: body.rider_capacity
    }))
    // the first restaurant is exactly at `near`, the others within about 1 km of it
    const shift = (i: number) => (i === 0 ? 0 : (Math.random() - 0.5) * 0.015)
    const places = owners.map((u, i) => ({
        _id: new mongoose.Types.ObjectId(), ownerId: u._id, name: `Eval Kitchen ${i + 1}`,
        loc: {
            lat: Math.max(-90, Math.min(90, body.near.lat + shift(i))),
            lng: Math.max(-180, Math.min(180, body.near.lng + shift(i)))
        }
    }))

    await User.insertMany([...riderUsers, ...owners, ...customers])
    await Promise.all([Rider.insertMany(riders), Restaurant.insertMany(places)])

    const token = (u: { _id: mongoose.Types.ObjectId, role: string }) =>
        makeToken({ id: u._id.toString(), role: u.role }, { sim: true })

    // rider and restaurant ids are the ones used in /api/riders/:id and in the order body
    res.json({
        riders: riders.map((r, i) => ({ id: r._id.toString(), token: token(riderUsers[i]!), capacity: r.capacity })),
        restaurants: places.map((p, i) => ({ id: p._id.toString(), token: token(owners[i]!) })),
        customers: customers.map((c) => ({ id: c._id.toString(), token: token(c) }))
    })
})

export default router
