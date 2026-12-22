import {z} from "zod"

export const registerSchema = z.object({
    name: z.string().min(2),
    email: z.email(),
    password: z.string().min(8),
    // no "admin" here: anyone could make themselves an admin
    role: z.enum(["customer","restaurant","rider"])
})

export const loginSchema = z.object({
    email: z.email(),
    password: z.string()
})