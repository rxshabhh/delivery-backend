import mongoose from "mongoose"

// every document in a response carries "id" next to "_id"
mongoose.set("toJSON", { virtuals: true })

const userSchema = new mongoose.Schema({
    name:{
        type: String,
        required: true
    },
    email:{
        type: String,
        required: true,
        unique: true
    },
    passwordHash:{
        type: String,
        required: true
    },
    role:{
        type: String,
        enum: ["customer","restaurant","rider","admin"],
        required: true
    }
},{timestamps:true})

const restaurantSchema = new mongoose.Schema({
    ownerId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    name:{
        type: String,
        required: true
    },
    loc:{
        lat:{ type: Number, required: true },
        lng:{ type: Number, required: true }
    }
},{timestamps:true})

const riderSchema = new mongoose.Schema({
    userId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
        unique: true
    },
    capacity:{
        type: Number,
        default: 2
    },
    active:{
        type: Number,
        default: 0,
        min: 0
    },
    online:{
        type: Boolean,
        default: false
    },
    // lastSeen:{
    //     type: Date
    // }
},{timestamps:true})

// sweeper finds silent riders
//riderSchema.index({ online: 1, lastSeen: 1 })

const orderSchema = new mongoose.Schema({
    customerId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    restaurantId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Restaurant",
        required: true
    },
    riderId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Rider"
    },
    status:{
        type: String,
        enum: ["PLACED","ACCEPTED","READY","PICKED_UP","DELIVERED","CANCELLED"],
        default: "PLACED"
    },
    paymentStatus:{
        type: String,
        enum: ["PENDING","PAID"],
        default: "PENDING"
    },
    // snapshot at order time, so later menu changes don't rewrite old orders
    items:[{
        _id: false,
        name:{ type: String, required: true },
        price:{ type: Number, required: true },
        qty:{ type: Number, required: true }
    }],
    // paise
    total:{
        type: Number,
        required: true,
        min: 0
    },
    deliveryLoc:{
        lat:{ type: Number, required: true }, // latitude
        lng:{ type: Number, required: true }    // longitude
    }
},{timestamps:true})

//scan optimization
orderSchema.index({ customerId: 1, createdAt: -1 })   // my orders
orderSchema.index({ restaurantId: 1, status: 1 })     // restaurant's orders
orderSchema.index({ status: 1, createdAt: 1 })        // waiting orders to dispatch

const offerSchema = new mongoose.Schema({
    orderId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Order",
        required: true
    },
    riderId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Rider",
        required: true
    },
    status:{
        type: String,
        enum: ["PENDING","ACCEPTED","EXPIRED","DECLINED"],
        default: "PENDING"
    },
    expiresAt:{
        type: Date,
        required: true
    }
},{timestamps:true})

// one live offer per order, enforced by the database
offerSchema.index({ orderId: 1 }, { unique: true, partialFilterExpression: { status: "PENDING" } })
// sweeper finds expired offers
offerSchema.index({ status: 1, expiresAt: 1 })

const eventSchema = new mongoose.Schema({
    orderId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Order",
        required: true,
        index: true
    },
    type:{
        type: String,
        required: true
    },
    data:{
        type: mongoose.Schema.Types.Mixed
    }
},{timestamps:true})

const webhookEventSchema = new mongoose.Schema({
    eventId:{
        type: String,
        required: true,
        unique: true
    }
},{timestamps:true})

// one row per (customer, Idempotency-Key): the unique index lets only one request claim a key
const idempotencySchema = new mongoose.Schema({
    customerId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    key:{
        type: String,
        required: true
    },
    bodyHash:{
        type: String,
        required: true
    },
    orderId:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Order"
    }
},{timestamps:true})

idempotencySchema.index({ customerId: 1, key: 1 }, { unique: true })
// keys are only useful for a day
idempotencySchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 })

export const User = mongoose.model("User",userSchema)
export const Restaurant = mongoose.model("Restaurant",restaurantSchema)
export const Rider = mongoose.model("Rider",riderSchema)
export const Order = mongoose.model("Order",orderSchema)
export const Offer = mongoose.model("Offer",offerSchema)
export const Event = mongoose.model("Event",eventSchema)
export const WebhookEvent = mongoose.model("WebhookEvent",webhookEventSchema)
export const IdempotencyKey = mongoose.model("IdempotencyKey",idempotencySchema)