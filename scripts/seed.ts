// Creates the demo logins listed in the README, in the database from MONGODB_URL. Safe to run again.
//   bun scripts/seed.ts
// Set SEED_ADMIN_PASSWORD to also create admin@demo.test. That password is never printed or stored in the repo.
import mongoose from "mongoose"
import { User, Restaurant, Rider } from "../src/schema"
import { hashPassword } from "../src/password"

type Role = "customer" | "restaurant" | "rider" | "admin"

async function account(role: Role, password: string){
    const email = `${role}@demo.test`
    const found = await User.findOne({ email })
    if(found) return found
    return User.create({ name: "Demo " + role, email, role, passwordHash: await hashPassword(password) })
}

await mongoose.connect(process.env.MONGODB_URL!)

await account("customer", "demo-password")

const owner = await account("restaurant", "demo-password")
const place = await Restaurant.findOne({ ownerId: owner._id })
    ?? await Restaurant.create({ ownerId: owner._id, name: "Demo Kitchen", loc: { lat: 12.97, lng: 77.59 } })

const riderUser = await account("rider", "demo-password")
if(!(await Rider.exists({ userId: riderUser._id }))) await Rider.create({ userId: riderUser._id })

const adminPassword = process.env.SEED_ADMIN_PASSWORD
if(adminPassword && adminPassword.length < 12) throw new Error("SEED_ADMIN_PASSWORD must be at least 12 characters")
if(adminPassword) await account("admin", adminPassword)

console.log("demo logins ready, restaurant id:", place.id, adminPassword ? "(admin ready)" : "(no admin: SEED_ADMIN_PASSWORD not set)")
await mongoose.disconnect()
