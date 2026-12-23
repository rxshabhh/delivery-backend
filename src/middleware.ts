import jwt from "jsonwebtoken"
import type { Request, Response, NextFunction } from "express"
import { AppError } from "./errors"

// Authentication Middleware
export function auth(req: Request, res: Response, next: NextFunction){

    const header = req.headers.authorization
    const token = header?.startsWith("Bearer ") ? header.slice(7) : null

    if(!token){
        throw new AppError(401,"UNAUTHORIZED","Token required")
    }

    try{
        const decoded = jwt.verify(token,process.env.JWT_SECRET!,{
            algorithms: ["HS256"]
        }) as jwt.JwtPayload

        res.locals.user = { id: decoded.sub, role: decoded.role }
    }catch{
        throw new AppError(401,"UNAUTHORIZED","Invalid token")
    }

    next()
}

// Role Middleware: requireRole("customer") or requireRole("restaurant","admin")
export function requireRole(...roles: string[]){
    return (req: Request, res: Response, next: NextFunction)=>{
        if(!roles.includes(res.locals.user.role)){
            throw new AppError(403,"FORBIDDEN","Your role cannot do this")
        }
        next()
    }
}