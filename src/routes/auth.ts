import { Router } from "express"
import jwt from "jsonwebtoken"
import { User, Rider } from "../schema"
import { AppError } from "../errors"
import { registerSchema, loginSchema } from "../types/auth"
import {auth} from "../middleware"
import { hashPassword } from "../password"

const router = Router()


export function makeToken(user: { id: string, role: string }, extra: object = {}) {
    return jwt.sign({ ...extra, sub: user.id, role: user.role }, process.env.JWT_SECRET!, { expiresIn: "1d" })
}

router.post("/register", async (req, res) => {
    const body = registerSchema.parse(req.body)
    const passwordHash = await hashPassword(body.password)

    try {
        const user = await User.create({
            name: body.name,
            email: body.email,
            passwordHash,
            role: body.role
        })
        // every rider user gets a Rider record (capacity, online, etc.)
        if (body.role === "rider") await Rider.create({ userId: user._id })

        res.status(201).json({
            token: makeToken(user),
            user: { id: user.id, name: user.name, email: user.email, role: user.role }
        })
    } catch (e: any) {
        // unique index on email caught a duplicate
        if (e.code === 11000) throw new AppError(409, "CONFLICT", "Email already registered")
        throw e
    }
})

router.post("/login", async (req, res) => {
    const body = loginSchema.parse(req.body)
    const user = await User.findOne({ email: body.email })
    const ok = user && await Bun.password.verify(body.password, user.passwordHash)

    if (!user || !ok) throw new AppError(401, "UNAUTHORIZED", "Invalid email or password")

    res.json({
        token: makeToken(user),
        user: { id: user.id, name: user.name, email: user.email, role: user.role }
    })
})

router.get("/me",auth,(req,res)=>{
    res.json(res.locals.user)
})

export default router