// current status -> next status -> roles allowed to do it
export const transitions: Record<string, Record<string, string[]>> = {
    PLACED:    { ACCEPTED: ["restaurant"], CANCELLED: ["customer","restaurant","admin"] },
    ACCEPTED:  { READY: ["restaurant"], CANCELLED: ["customer","restaurant","admin"] },
    READY:     { PICKED_UP: ["rider"], CANCELLED: ["admin"] },
    PICKED_UP: { DELIVERED: ["rider"] },
    DELIVERED: {},
    CANCELLED: {}
}