import type { Request, Response, NextFunction } from "express"
import jwt from "jsonwebtoken"
import { timingSafeEqual } from "node:crypto"

const WINDOW_MS = 60_000

// requests per minute per user (per IP when there is no valid token). 0 turns the limiter off.
function limit(){
    const n = Number(process.env.RATE_LIMIT_PER_MIN)
    return Number.isFinite(n) && process.env.RATE_LIMIT_PER_MIN ? n : 600
}

// ponytail: counters live in memory, so each server counts alone; move to Redis with a second server
const counts = new Map<string, number>()
let bucket = 0

function hasSimToken(req: Request){
    const secret = (process.env.SIM_TOKEN ?? "").trim()
    const given = req.header("x-sim-token") ?? ""
    if(!secret || given.length !== secret.length) return false
    return timingSafeEqual(Buffer.from(given), Buffer.from(secret))
}

// who is asking, and is it a test account made by /api/eval/actors (those are never limited)
function who(req: Request){
    const header = req.headers.authorization
    if(header?.startsWith("Bearer ")){
        try{
            const p = jwt.verify(header.slice(7), process.env.JWT_SECRET!, { algorithms: ["HS256"] }) as jwt.JwtPayload
            return { key: "u:" + p.sub, exempt: p.sim === true }
        }catch{ /* bad token: count it against the IP */ }
    }
    return { key: "ip:" + req.ip, exempt: false }
}

export function rateLimit(req: Request, res: Response, next: NextFunction){
    const max = limit()
    const { key, exempt } = who(req)
    if(max === 0 || exempt || hasSimToken(req)){
        next()
        return
    }

    const now = Date.now()
    const current = Math.floor(now / WINDOW_MS)
    if(current !== bucket){
        bucket = current
        counts.clear()
    }
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)

    res.setHeader("X-RateLimit-Limit", String(max))
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - count)))
    if(count > max){
        const retry = Math.ceil(((current + 1) * WINDOW_MS - now) / 1000)
        res.setHeader("Retry-After", String(retry))
        res.status(429).json({
            error: { code: "RATE_LIMITED", message: "Too many requests, slow down", details: { retryAfterSeconds: retry } }
        })
        return
    }
    next()
}
