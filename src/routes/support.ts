import { Router } from "express"
import { auth } from "../middleware"
import { askSchema } from "../types/support"
import { askSupport } from "../support"

const router = Router()

router.post("/ask", auth, async (req, res) => {
    const body = askSchema.parse(req.body)
    const result = await askSupport(res.locals.user, body.orderId, body.question)
    res.json(result)
})

export default router