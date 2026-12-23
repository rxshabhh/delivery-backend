import {z} from "zod"

export const createRestaurantSchema = z.object({
    name: z.string().min(2),
    loc: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180)
    })
})