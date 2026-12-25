import { test, expect } from "bun:test"
import { classifyDelay } from "../src/delay"
import { fitsStatus } from "../src/support"

const now = new Date("2026-12-24T12:00:00Z")
const ago = (min: number) => new Date(now.getTime() - min * 60_000)

test("PLACED unpaid for 15 min -> payment_pending", () => {
    const r = classifyDelay({ status: "PLACED", paymentStatus: "PENDING", hasRider: false }, [{ type: "PLACED", at: ago(15) }], now)
    expect(r).toBe("payment_pending")
})

test("PLACED paid for 15 min -> restaurant_slow", () => {
    const r = classifyDelay({ status: "PLACED", paymentStatus: "PAID", hasRider: false }, [{ type: "PLACED", at: ago(15) }], now)
    expect(r).toBe("restaurant_slow")
})

test("READY 5 min, no rider -> no_rider_available", () => {
    const r = classifyDelay({ status: "READY", paymentStatus: "PAID", hasRider: false }, [{ type: "READY", at: ago(5) }], now)
    expect(r).toBe("no_rider_available")
})

test("ACCEPTED 25 min -> restaurant_slow", () => {
    const r = classifyDelay({ status: "ACCEPTED", paymentStatus: "PAID", hasRider: false }, [{ type: "ACCEPTED", at: ago(25) }], now)
    expect(r).toBe("restaurant_slow")
})

test("READY 12 min, rider assigned -> rider_slow", () => {
    const r = classifyDelay({ status: "READY", paymentStatus: "PAID", hasRider: true }, [{ type: "READY", at: ago(12) }], now)
    expect(r).toBe("rider_slow")
})

test("PICKED_UP 40 min -> rider_slow", () => {
    const r = classifyDelay({ status: "PICKED_UP", paymentStatus: "PAID", hasRider: true }, [{ type: "PICKED_UP", at: ago(40) }], now)
    expect(r).toBe("rider_slow")
})

test("on time and finished orders -> null", () => {
    expect(classifyDelay({ status: "PLACED", paymentStatus: "PAID", hasRider: false }, [{ type: "PLACED", at: ago(2) }], now)).toBeNull()
    expect(classifyDelay({ status: "DELIVERED", paymentStatus: "PAID", hasRider: true }, [], now)).toBeNull()
})

test("support: an answer that doesn't fit the real status is rejected", () => {
    expect(fitsStatus("Your rider is online, so the order is on the way.", "DELIVERED")).toBe(false)
    expect(fitsStatus("Your order is ready and is on the way.", "READY")).toBe(false)
    expect(fitsStatus("Your order was picked up and has been delivered.", "PICKED_UP")).toBe(false)
    expect(fitsStatus("", "PLACED")).toBe(false)
    expect(fitsStatus("Your order has been delivered.", "DELIVERED")).toBe(true)
    expect(fitsStatus("Your order was accepted and is being prepared.", "ACCEPTED")).toBe(true)
})
