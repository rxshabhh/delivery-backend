export type Point = { lat: number, lng: number }

// calibration knob: average rider speed
export const SPEED_KMH = Number(process.env.RIDER_SPEED_KMH) || 25

export function haversineKm(a: Point, b: Point){
    const R = 6371
    const rad = (d: number) => d * Math.PI / 180
    const dLat = rad(b.lat - a.lat)
    const dLng = rad(b.lng - a.lng)
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
    return 2 * R * Math.asin(Math.sqrt(h))
}

// seconds until delivery; before pickup the rider still has to reach the restaurant first
export function etaSeconds(status: string, rider: Point, restaurant: Point, customer: Point){
    if(status === "DELIVERED") return 0
    if(status === "CANCELLED") return null

    const km = status === "PICKED_UP"
        ? haversineKm(rider, customer)
        : haversineKm(rider, restaurant) + haversineKm(restaurant, customer)

    return Math.ceil(km / SPEED_KMH * 3600)
}