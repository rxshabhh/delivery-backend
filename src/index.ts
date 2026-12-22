import express from "express"
import mongoose from "mongoose"

const app = express()

app.get("/health",(req,res)=>{
    res.json({
        status: "ok",
        db: mongoose.connection.readyState === 1 ? "up" : "down"
    })
})

async function main(){
    await mongoose.connect(process.env.MONGODB_URL!)
    app.listen(process.env.PORT || 3000)
}

main().catch((e)=>{

    console.error("Startup failed: ",e)
    process.exit(1)
})