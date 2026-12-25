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
import {startDispatchWorker} from "./queue"
import webhookRouter from "./routes/webhooks"
import supportRouter from "./routes/support"
import evalRouter from "./routes/eval"
import {rateLimit} from "./ratelimit"
import {openapi,docsHtml} from "./openapi"
import {llmConfigured} from "./support"

const app = express()
app.set("trust proxy", 1) // behind Render's proxy, so req.ip is the real client
app.use("/api/payments",webhookRouter) // comes before as it needs raw body
app.use(express.json())
app.use("/api",rateLimit)
app.use("/api/auth",authRouter)
app.use("/api/restaurants",restaurantRouter)
app.use("/api/orders",orderRouter)
app.use("/api/riders",riderRouter)
// test hook from the brief, only exists when EVAL_MODE=true (see DECISIONS D17)
if(process.env.EVAL_MODE === "true") app.use("/api/eval",evalRouter)

app.get("/openapi.json",(req,res)=>{ res.json(openapi) })
app.get("/",(req,res)=>{ res.redirect("/docs") }) // the bare link opens the API docs
app.get("/docs",(req,res)=>{ res.type("html").send(docsHtml) })
app.use("/api/support",supportRouter)

// routes

app.get("/health",(req,res)=>{
    res.json({
        status: "ok",
        db: mongoose.connection.readyState === 1 ? "up" : "down",
        redis: redis.status === "ready" ? "up" : "down",
        llm: llmConfigured() ? "configured" : "missing"
    })
})

app.use(notFound)
app.use(errorHandler)



async function main(){
    await mongoose.connect(process.env.MONGODB_URL!)
    await mongoose.syncIndexes()
    startSweeper()
    void startDispatchWorker()
    app.listen(process.env.PORT || 3000)
}

main().catch((e)=>{
    console.error("Startup failed: ",e)
    process.exit(1)
})