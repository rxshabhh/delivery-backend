import express from "express"
import mongoose from "mongoose"
import {notFound,errorHandler} from "./errors"
import "./schema"

const app = express()
app.use(express.json())

// routes

app.get("/health",(req,res)=>{
    res.json({
        status: "ok",
        db: mongoose.connection.readyState === 1 ? "up" : "down"
    })
})

app.use(notFound)
app.use(errorHandler)



async function main(){
    await mongoose.connect(process.env.MONGODB_URL!)
    await mongoose.syncIndexes()
    app.listen(process.env.PORT || 3000)
}

main().catch((e)=>{
    console.error("Startup failed: ",e)
    process.exit(1)
})