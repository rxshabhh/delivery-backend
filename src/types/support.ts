import { z } from "zod"

// both spellings are accepted; without an order id a customer means their latest order
export const askSchema = z.object({
    orderId: z.string().optional(),
    order_id: z.string().optional(),
    question: z.string().min(1).max(500).optional(),
    message: z.string().min(1).max(500).optional()
}).transform((b) => ({ orderId: b.orderId ?? b.order_id, question: b.question ?? b.message }))
  .refine((b) => b.question !== undefined, { message: "question is required", path: ["question"] })
