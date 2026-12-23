import mongoose from "mongoose"
import { Order, Restaurant, Rider } from "./schema"
import { AppError } from "./errors"

export type AuthUser = { id: string, role: string }

// loads the order and checks this user is allowed to touch it
export async function getOrderFor(user: AuthUser, orderId: string){

    if(!mongoose.isValidObjectId(orderId)){
        throw new AppError(404,"NOT_FOUND","Order not found")
    }

    const order = await Order.findById(orderId)
    if(!order){
        throw new AppError(404,"NOT_FOUND","Order not found")
    }

    if(user.role === "admin") return order

    if(user.role === "customer" && order.customerId.toString() === user.id){
        return order
    }

    if(user.role === "restaurant"){
        const restaurant = await Restaurant.findOne({ _id: order.restaurantId, ownerId: user.id })
        if(restaurant) return order
    }

    if(user.role === "rider"){
        const rider = await Rider.findOne({ userId: user.id })
        if(rider && order.riderId?.toString() === rider.id) return order
    }

    throw new AppError(403,"FORBIDDEN","This is not your order")
}

// loads the rider and checks this user owns it (admin can touch any)
export async function getRiderFor(user: AuthUser, riderId: string){

    if(!mongoose.isValidObjectId(riderId)){
        throw new AppError(404,"NOT_FOUND","Rider not found")
    }

    const rider = await Rider.findById(riderId)
    if(!rider){
        throw new AppError(404,"NOT_FOUND","Rider not found")
    }

    if(user.role === "admin" || rider.userId.toString() === user.id){
        return rider
    }

    throw new AppError(403,"FORBIDDEN","This is not your rider account")
}