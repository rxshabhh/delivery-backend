import express from "express"
import mongoose from "mongoose"
import {notFound,errorHandler} from "./errors"
import "./schema"
import authRouter from "./routes/auth"
import restaurantRouter from "./routes/restaurants"
import orderRouter from "./routes/orders"
import {redis} from "./redis"
import riderRouter from "./routes/riders"
import {startSweeper} from "./sweeper"
import webhookRouter from "./routes/webhooks"
import supportRouter from "./routes/support"

const app = express()
app.use("/api/webhooks",webhookRouter) // comes before as it needs raw body
app.use(express.json())
app.use("/api/auth",authRouter)
app.use("/api/restaurants",restaurantRouter)
app.use("/api/orders",orderRouter)
app.use("/api/riders",riderRouter)
app.use("/api/support",supportRouter)

// routes

app.get("/health",(req,res)=>{
    res.json({
        status: "ok",
        db: mongoose.connection.readyState === 1 ? "up" : "down",
        redis: redis.status === "ready" ? "up" : "down"
    })
})

app.use(notFound)
app.use(errorHandler)



async function main(){
    await mongoose.connect(process.env.MONGODB_URL!)
    await mongoose.syncIndexes()
    startSweeper()
    app.listen(process.env.PORT || 3000)
}

main().catch((e)=>{
    console.error("Startup failed: ",e)
    process.exit(1)
})