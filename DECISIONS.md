# Decisions

## D1: Express + TypeScript + Bun + MongoDB (Mongoose) + Redis

**Problem:** Pick a stack I can explain on camera.

**Options:** Fastify + Postgres (the plan's default), or Express + Mongo.

**Choice:** Express, Bun, MongoDB with Mongoose, Redis (ioredis, BullMQ later).

**Why:** I know these better, and Bun runs TypeScript with no build step.

**Trade-off:** Mongo has no SQL conditional UPDATE. Each no-double-assignment rule needs a Mongo version:
- One live offer per order: unique partial index on `orderId` where `status = "PENDING"`.
- Rider capacity: `updateOne` with `$expr` (`active < capacity`) plus `$inc`, then check `modifiedCount`.
- Accept offer: `findOneAndUpdate` with `$expr` on `$$NOW`, so expiry uses DB time and not app time.
- Webhook replay and idempotency keys: unique indexes.

Never use `doc.save()` for these updates, because it reads, modifies and writes, which is the race I'm avoiding.

## D2: One error format everywhere
**Problem:** Clients and the simulator need predictable errors.
**Choice:** Every error is `{ "error": { "code": "...", "message": "...", "details": ... } }`.
**Codes:** VALIDATION_ERROR (400), UNAUTHORIZED (401), FORBIDDEN (403), NOT_FOUND (404), CONFLICT (409), UNPROCESSABLE (422), INTERNAL (500).
**Why:** One shape means one place to handle errors, and the client never has to guess.

