import {z} from "zod"

// the brief writes its fields in snake_case, so both spellings are accepted
function alias(names: Record<string, string>){
    return (v: unknown) => {
        if(!v || typeof v !== "object" || Array.isArray(v)) return v
        const out: Record<string, unknown> = { ...v }
        for(const [from, to] of Object.entries(names)){
            if(out[to] === undefined && out[from] !== undefined) out[to] = out[from]
        }
        return out
    }
}

const itemSchema = z.preprocess(alias({ quantity: "qty" }), z.object({
    name: z.string().min(1),
    price: z.number().int().positive(),   // paise
    qty: z.number().int().positive()
}))

export const createOrderSchema = z.preprocess(
    alias({ restaurant_id: "restaurantId", delivery_loc: "deliveryLoc", delivery_location: "deliveryLoc" }),
    z.object({
        restaurantId: z.string().regex(/^[0-9a-f]{24}$/),
        items: z.array(itemSchema).min(1),
        deliveryLoc: z.object({
            lat: z.number().min(-90).max(90),
            lng: z.number().min(-180).max(180)
        })
    })
)

export const updateStatusSchema = z.object({
    status: z.enum(["ACCEPTED","READY","PICKED_UP","DELIVERED","CANCELLED"])
})
