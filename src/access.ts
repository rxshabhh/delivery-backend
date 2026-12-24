import mongoose from "mongoose"
import { Order, Restaurant, Rider } from "./schema"
import { AppError } from "./errors"

export type AuthUser = { id: string, role: string }

// Facts that never change once created (no route edits them), kept in memory to save DB reads.
// If a route ever edits a restaurant, it must clear its entry here.
const restaurants = new Map<string, { ownerId: string, loc: { lat: number, lng: number } }>()
const riderIdByUser = new Map<string, string>()

export async function getRestaurant(id: string){
    let r = restaurants.get(id)
    if(!r){
        const doc = await Restaurant.findById(id)
        if(!doc) return null
        r = { ownerId: doc.ownerId.toString(), loc: { lat: doc.loc!.lat, lng: doc.loc!.lng } }
        restaurants.set(id, r)
    }
    return r
}

async function riderIdOf(userId: string){
    let id = riderIdByUser.get(userId)
    if(!id){
        const doc = await Rider.findOne({ userId }).select("_id")
        if(!doc) return null
        id = doc.id as string
        riderIdByUser.set(userId, id)
    }
    return id
}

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
        const restaurant = await getRestaurant(order.restaurantId.toString())
        if(restaurant?.ownerId === user.id) return order
    }

    if(user.role === "rider"){
        const riderId = await riderIdOf(user.id)
        if(riderId && order.riderId?.toString() === riderId) return order
    }

    throw new AppError(403,"FORBIDDEN","This is not your order")
}

// rider id -> owner user id. It never changes, so polls and pings don't need a DB read each time.
const riderOwners = new Map<string, string>()

// checks this user owns the rider (admin can touch any) and returns its id
export async function getRiderFor(user: AuthUser, riderId: string){

    if(!mongoose.isValidObjectId(riderId)){
        throw new AppError(404,"NOT_FOUND","Rider not found")
    }

    let owner = riderOwners.get(riderId)
    if(!owner){
        const rider = await Rider.findById(riderId).select("userId")
        if(!rider){
            throw new AppError(404,"NOT_FOUND","Rider not found")
        }
        owner = rider.userId.toString()
        riderOwners.set(riderId, owner)
    }

    if(user.role === "admin" || owner === user.id){
        const _id = new mongoose.Types.ObjectId(riderId)
        return { _id, id: _id.toString() }
    }

    throw new AppError(403,"FORBIDDEN","This is not your rider account")
}