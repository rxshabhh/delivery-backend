import { Router } from "express"
import { Restaurant } from "../schema"
import { auth, requireRole } from "../middleware"
import { createRestaurantSchema } from "../types/restaurant"

const router = Router()

router.post("/", auth, requireRole("restaurant"), async (req, res) => {
    const body = createRestaurantSchema.parse(req.body)

    const restaurant = await Restaurant.create({
        ownerId: res.locals.user.id,
        name: body.name,
        loc: body.loc
    })

    res.status(201).json(restaurant)
})

export default router