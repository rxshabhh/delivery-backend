export type DelayReason = "restaurant_slow" | "no_rider_available" | "rider_slow" | "payment_pending"
export type Ev = { type: string, at: Date }

// minutes
export const LIMITS = { accept: 10, prep: 20, dispatch: 2, pickup: 10, transit: 30 }

export function classifyDelay(
    order: { status: string, paymentStatus: string, hasRider: boolean },
    events: Ev[],
    now: Date = new Date()
): DelayReason | null {

    // minutes since the last event of this type (0 if it never happened)
    function since(type: string){
        const e = events.filter(x => x.type === type).at(-1)
        if(!e) return 0
        return (now.getTime() - e.at.getTime()) / 60_000
    }

    if(order.status === "PLACED"){
        if(since("PLACED") <= LIMITS.accept) return null
        return order.paymentStatus === "PENDING" ? "payment_pending" : "restaurant_slow"
    }

    if(order.status === "ACCEPTED"){
        const t = since("ACCEPTED")
        if(!order.hasRider && t > LIMITS.dispatch) return "no_rider_available"
        if(order.hasRider && t > LIMITS.prep) return "restaurant_slow"
        return null
    }

    if(order.status === "READY"){
        const t = since("READY")
        if(!order.hasRider && t > LIMITS.dispatch) return "no_rider_available"
        if(order.hasRider && t > LIMITS.pickup) return "rider_slow"
        return null
    }

    if(order.status === "PICKED_UP" && since("PICKED_UP") > LIMITS.transit) return "rider_slow"

    return null
}