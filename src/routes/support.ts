import { Router } from "express"
import { auth, requireRole } from "../middleware"
import { AppError } from "../errors"
import { Order } from "../schema"
import { askSchema } from "../types/support"
import { askSupport, delayReport } from "../support"

const router = Router()

router.post("/ask", auth, async (req, res) => {
    const body = askSchema.parse(req.body)
    const user = res.locals.user

    let orderId = body.orderId
    if(!orderId && user.role === "customer"){
        const latest = await Order.findOne({ customerId: user.id }).sort({ createdAt: -1 }).select("_id")
        orderId = latest?.id
    }
    if(!orderId){
        throw new AppError(400,"VALIDATION_ERROR","order_id is required")
    }

    const result = await askSupport(user, orderId, body.question!)
    res.json(result)
})

// for ops: every open order from the last day with its delay reason
router.get("/delays", auth, requireRole("admin"), async (req, res) => {
    res.json(await delayReport())
})

export default router
