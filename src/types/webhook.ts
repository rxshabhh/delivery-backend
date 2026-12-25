import {z} from "zod"

export const webhookEnvelopeSchema = z.object({
    id: z.string().min(1),
    type: z.string(),
    data: z.unknown()
})

export const paymentDataSchema = z.object({
    order_id: z.string().regex(/^[0-9a-f]{24}$/),
    amount: z.number().int().positive()
})