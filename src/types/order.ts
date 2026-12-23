import {z} from "zod"

export const createOrderSchema = z.object({
    restaurantId: z.string().regex(/^[0-9a-f]{24}$/),
    items: z.array(z.object({
        name: z.string().min(1),
        price: z.number().int().positive(),   // paise
        qty: z.number().int().positive()
    })).min(1),
    deliveryLoc: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180)
    })
})

export const updateStatusSchema = z.object({
    status: z.enum(["ACCEPTED","READY","PICKED_UP","DELIVERED","CANCELLED"])
})