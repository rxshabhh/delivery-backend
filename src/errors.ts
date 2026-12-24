import type {RequestHandler,ErrorRequestHandler} from "express"
import {ZodError} from "zod"

export class AppError extends Error{

    constructor(
        public status: number,
        public code: string,
        message: string,
        public details?: unknown,
    ){
        super(message)
    }
}

// when no routes matched

export const notFound : RequestHandler = (req,res)=>{

    res.status(404).json({
        error:{
            code:"NOT_FOUND",
            message:"Route not found"
        }
    })
}

// routes throws

export const errorHandler : ErrorRequestHandler = (err,req,res,next)=>{
    if(err instanceof AppError){
        res.status(err.status).json({
            error: {
                code: err.code,
                message: err.message,
                details: err.details
            }
        })
        return
    }

    if(err instanceof ZodError){
        res.status(400).json({
            error:{
                code:"VALIDATION_ERROR",
                message:"Invalid request",
                details:err.issues
            }
        })

        return
    }

        // express.json() throws this when the body isn't valid JSON
    if((err as any)?.type === "entity.parse.failed"){
        res.status(400).json({
            error:{
                code:"BAD_JSON",
                message:"Request body is not valid JSON"
            }
        })

        return
    }

    console.error(err)
    res.status(500).json({
        error:{
            code:"INTERNAL",
            message:"Something went wrong"
        }
    })
}

