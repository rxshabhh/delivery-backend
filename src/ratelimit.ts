import type { Request, Response, NextFunction } from "express"
import jwt from "jsonwebtoken"
import { timingSafeEqual } from "node:crypto"
import { redis } from "./redis"

const WINDOW_S = 60

// requests per minute per user (per IP when there is no token). 0 turns the limiter off.
function limit(){
    const n = Number(process.env.RATE_LIMIT_PER_MIN)
    return Number.isFinite(n) && process.env.RATE_LIMIT_PER_MIN ? n : 600
}

// the load simulator sends X-Sim-Token: <SIM_TOKEN> and is never limited
function isSimulator(req: Request){
    const secret = (process.env.SIM_TOKEN ?? "").trim()
    const given = req.header("x-sim-token") ?? ""
    if(!secret || given.length !== secret.length) return false
    return timingSafeEqual(Buffer.from(given), Buffer.from(secret))
}

// who is asking: the user id in the bearer token (not verified here, auth does that), else the IP
function who(req: Request){
    const header = req.headers.authorization
    if(header?.startsWith("Bearer ")){
        const payload = jwt.decode(header.slice(7)) as jwt.JwtPayload | null
        if(payload?.sub) return "u:" + payload.sub
    }
    return "ip:" + req.ip
}

export async function rateLimit(req: Request, res: Response, next: NextFunction){
    const max = limit()
    if(max === 0 || isSimulator(req)){
        next()
        return
    }

    try{
        const bucket = Math.floor(Date.now() / 1000 / WINDOW_S)
        const key = `rl:${who(req)}:${bucket}`
        const count = await redis.incr(key)
        if(count === 1) await redis.expire(key, WINDOW_S * 2)

        res.setHeader("X-RateLimit-Limit", String(max))
        res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - count)))

        if(count > max){
            const retry = WINDOW_S - (Math.floor(Date.now() / 1000) % WINDOW_S)
            res.setHeader("Retry-After", String(retry))
            res.status(429).json({
                error: { code: "RATE_LIMITED", message: "Too many requests, slow down", details: { retryAfterSeconds: retry } }
            })
            return
        }
    }catch(e){
        // if Redis is down the limiter must not take the API down with it
        console.error("rate limiter skipped:", e)
    }
    next()
}
