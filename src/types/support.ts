import { z } from "zod"

export const askSchema = z.object({
    orderId: z.string(),
    question: z.string().min(1).max(500)
})