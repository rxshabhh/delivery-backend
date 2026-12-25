import { z } from "zod"

export const actorsSchema = z.object({
    riders: z.number().int().min(0).max(1000).default(0),
    restaurants: z.number().int().min(0).max(200).default(0),
    customers: z.number().int().min(0).max(1000).default(0),
    near: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180)
    }).default({ lat: 12.97, lng: 77.59 }),
    rider_capacity: z.number().int().min(1).max(20).default(2)
})
