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

## D3: Data model (6 collections)

**Choice:** User, Restaurant, Rider, Order, Offer, Event. (WebhookEvent is added later)
- Modeled on common food-delivery design patterns, not on any company's internal schema.
- Restaurant is its own entity. A user with the restaurant role owns it, and its location is used for rider search.
- Rider live location is NOT in Mongo. Redis GEO holds only the latest position per rider, plus lastSeen.
- Money is stored as integer paise, so the webhook amount check compares exact numbers.
- Order stores a snapshot of items (name, price) and the delivery address at order time.
- Offer has a unique partial index on orderId where status is PENDING. The database refuses a second live offer for an order.
- Event is an append-only log, one row per state change. M7 delay classification reads from it.
- Indexes match the hot queries: my orders, restaurant orders, waiting orders, expired offers, silent riders.

**Trade-off:** capacity (`active`) is a counter on Rider, so every path that frees a slot must decrement it (expire, cancel, decline, offline). Each path gets a test.

## D4: Auth = JWT + Bun.password hashing

**Choice:** register and login return a JWT (`sub` = user id, `role`, 1 day expiry). Passwords are hashed with argon2id (19 MiB, 2 passes, the OWASP minimum, chosen because the default settings were slow on a small server), never stored in plain text.
- Wrong email and wrong password return the same 401 message, so nobody can probe which emails exist.
- "admin" cannot be self-registered. Admins are created by a seed script.
- Role check (what kind of user) and ownership check (is this YOUR order/rider) are separate middleware, because role alone lets any rider touch any rider's data.

**Trade-off:** no refresh tokens or logout. A 1-day token is enough for this project.

## D5: State machine as one data table
**Choice:** one `transitions` table: current status, then next status, then the roles allowed to trigger it. No scattered `if` checks.
- PLACED -> ACCEPTED (restaurant) | CANCELLED (customer, restaurant, admin)
- ACCEPTED -> READY (restaurant) | CANCELLED (customer, restaurant, admin)
- READY -> PICKED_UP (rider) | CANCELLED (admin)
- PICKED_UP -> DELIVERED (rider)
- Invalid move = 409 CONFLICT. Valid move by the wrong role = 403 FORBIDDEN.
- The status change is one conditional update (`status` must still equal what I read), so two simultaneous changes can't both win.
- Ownership is checked separately (access.ts): customer = own orders, restaurant = own restaurant's orders, rider = assigned orders.

## D6: Dispatch = nearest by ETA, Redis GEO, expanding radius

**Choice:** candidates from GEOSEARCH around the restaurant (2, 5, 10 km), filtered by online and free slot, ranked by ETA then fewest active orders. One offer at a time, 30s expiry, next-best rider on expiry. Waiting orders served oldest first.
- From Uber's matching write-up: rank by ETA, not raw distance; search neighbours as well as the same area; batching is a later improvement.
- From Zomato's write-up: dispatch is its own module; every state change is an event.
- H3 hexagons: not in code. GEO gives the same candidate search with less state to keep correct; H3 is the sharding plan at scale.
**Trade-off:** greedy one-order-at-a-time can be worse overall than batching.

## D7: Rider location lives in Redis only

**Choice:** `riders:geo` (GEO) holds the latest position of online riders. `riders:seen` (sorted set, score = last ping time) says who is online and since when. A location ping writes both in one pipeline and never touches Mongo.
- Going online adds the rider; going offline (or 60s silence) removes them.
- Mongo `Rider.online` is the flag dispatch checks while reserving capacity, so a rider can't get an order after going offline.
- No location history. If I needed it, I'd batch it.

**Trade-off:** each ping does one Mongo read to check the rider id belongs to the caller. Fine for 100 riders; at scale I'd cache it.
**Scaling answer:** latest-only in Redis, batch any history, shard by area (H3 cells).

## D8: Dispatch starts when the restaurant accepts

**Replaced by D20:** it now starts at READY, in a queue worker. The reserve-then-offer steps below still hold.

**Choice:** when an order becomes ACCEPTED, find a rider. Reserve a slot first, then create the offer. If creating the offer fails, give the slot back.
- Candidates: GEOSEARCH around the restaurant at 2, 5, then 10 km. Skip riders already offered this order. Filter online and free slot.
- Rank: nearest first, tie-break fewest active orders.
- Reserve: `updateOne` with online and `active < capacity` in the filter, then `$inc`. Zero modified = rider just filled up, try the next.
- The unique partial index stops a second live offer for the same order. If it fires, release the slot just taken.
- Clocks: accept and the sweeper compare `expiresAt` against the DB's `$$NOW` inside one conditional update, so exactly one wins. The app only stamps the expiry when creating the offer. Skew shifts the window by milliseconds.
- No rider free: returns "waiting". The retry loop (later) picks the order up again.

## D9: Accept and decline are single conditional updates
**Choice:** accept = one update that needs status PENDING, my rider id, and `expiresAt > $$NOW`. Zero rows = 409. Decline = one update that needs status PENDING; the winner releases the slot once and asks the next rider.
**Why:** two simultaneous accepts, or an accept after the timeout, can never both succeed. The database decides, not the app.

## D10: The sweeper is the source of truth for expiry and retries

**Choice:** every 2 seconds one sweep (a) expires PENDING offers whose `expiresAt <= $$NOW`, frees the slot and re-dispatches, (b) re-dispatches ACCEPTED orders with no rider, oldest first.
- `expireOffer` is one conditional update (PENDING to EXPIRED). Only the caller that flips it releases the slot, so running it twice or from two app instances can't double-release.
- No delayed job per offer: 2 seconds of lag is fine, and there is one thing less to keep in step.
- Waiting orders are tried oldest first and none is skipped, so a far order can't block the line.

**Trade-off:** up to 2s expiry lag. Slot release is two writes (flip status, then decrement); a crash between them leaks a slot. Later, a reconciler could recompute `active` from offers and orders.

## D11: Every way a slot is held has a way back

| Slot held by | Released when | By |
|---|---|---|
| pending offer | expires / declined / order cancelled / rider offline | the one call that flips PENDING to EXPIRED or DECLINED |
| assigned order | order DELIVERED or CANCELLED | the one status change that wins the conditional update |

- Silent riders: the sweeper finds riders whose last ping is older than 60s (Redis sorted set), marks them offline, and closes their pending offers.
- An offline rider keeps orders they already accepted; only pending offers are taken back.
- Known gap: a dispatch that reserved a slot just before the rider went offline may create one offer after the offline cleanup. It closes at its 30s timeout.

## D12: Webhook = Stripe pattern, verified on the raw bytes

**Choice:** signature = HMAC-SHA256(secret, "<t>.<raw body>"), header `X-Signature: t=...,v1=...`.
- The route reads the body as raw bytes. Parsing JSON first and re-serializing could change the bytes and break the signature, and it would let a tampered body through a lax check.
- `crypto.timingSafeEqual` for the compare (after a length check, because it throws on different lengths).
- Timestamp more than 5 minutes away from now is rejected, so a captured request can't be replayed later.
- Order of work: check the order and amount, mark paid with a conditional update (PENDING to PAID, so repeating it is harmless), then store the event id in a collection with a unique index. A repeated event id is a no-op.
- Amount must equal `order.total` exactly (integers in paise), else 422.

**Trade-off:** a crash between marking paid and storing the event id is safe, because a retry just marks paid again (no change) and then stores the id. A second payment for an already-paid order is ignored; refunding is out of scope.

## D13: Tracking = SSE with one shared loop, ETA from straight-line distance

**Choice:** `GET /api/orders/:id/track` is Server-Sent Events. One loop serves all open streams: every 1.5s it reads all tracked orders (one Mongo query) and their riders' positions (one Redis GEOPOS), and each stream gets an event only when its payload changed.
- ETA = straight-line (haversine) distance / `RIDER_SPEED_KMH` (default 25). Before pickup it includes the leg rider -> restaurant -> customer, after pickup rider -> customer.
- Ownership check runs before the stream starts. Same bearer-token auth as every other route (browser EventSource can't send headers; curl and fetch can).
- Stream ends itself on DELIVERED or CANCELLED. Heartbeat comment every ~14s keeps proxies from dropping it.

**Trade-off:** up to 1.5s of delay, but the cost doesn't grow with one query per viewer. At scale: publish changes to Redis pub/sub and let streams subscribe.
**Known gap:** straight-line distance ignores roads. A rider who goes offline has no position, so ETA is null.


## D14: Support assistant = LLM with 3 read-only tools, delay reason computed in code

**Choice:** `POST /api/support/ask` runs a small tool loop on a Groq-hosted model (`openai/gpt-oss-20b`). The tools are `get_order`, `get_rider_status` and `get_order_events`. The system prompt says to answer only from tool results. The response returns the answer, the tool-call trace and the delay reason.
- The delay reason is NOT decided by the model. `classifyDelay` (src/delay.ts) reads event timestamps and returns `payment_pending`, `restaurant_slow`, `no_rider_available`, `rider_slow` or null. The result comes back inside a tool result, so the model only phrases it.
- Every tool call re-runs `getOrderFor`, so a prompt-injected order id still gets a 403, not someone else's data. Order and rider ids are stripped from the event details.
- The model name is the `GROQ_MODEL` env var, so changing provider only touches `src/support.ts`.

**Trade-off:** thresholds (accept 10 min, prep 20, dispatch 2, pickup 10, transit 30) are my guesses, kept in one `LIMITS` object. A small model can emit a bad tool call. The loop turns that into a tool error, never a crash.
**Update (D14):** `delayReason` is now always computed by the server after the tool loop, so it no longer depends on which tools the model called. The server itself always runs `get_order` and `get_order_events` first, and checks that the answer names the real status. If the LLM fails or its answer doesn't fit, the customer gets a plain sentence built from the real status and delay reason (`source: "order_data"`), and the upstream status goes to the server log. `GET /api/support/delays` runs the same classification over all open orders for ops.

## D15: Idempotency-Key on order creation, claimed by a unique index

**Problem:** a client that times out and retries `POST /api/orders` must not create two orders.
**Choice:** optional `Idempotency-Key` header. A collection with a unique index on (customer, key) stores the key, a hash of the parsed body, and the order id.
- First request claims the key by inserting the row. The unique index makes the claim atomic, so 10 simultaneous requests with one key create exactly one order.
- Same key and same body: the stored order comes back (200, `Idempotent-Replayed: true`).
- Same key and a different body: 422 `IDEMPOTENCY_MISMATCH`.
- Same key while the first request is still running: wait up to 6 seconds for its order and return that one. After that 409, retry.
- If creating the order fails, the key is deleted so the client can retry with it.
- Keys expire after 24 hours (TTL index).

**Trade-off:** keys are scoped per customer, not global. A crash between creating the order and saving its id on the key leaves a key that answers 409 until it expires.

## D16: Rate limit per user, in memory

**Choice:** fixed one-minute window, counted per verified user id (per IP without a valid token). Default 600 requests per minute, `RATE_LIMIT_PER_MIN` changes it and `0` turns it off. Over the limit: 429 with `Retry-After` and the normal error shape.
- Not limited: tokens made by `/api/eval/actors` (they carry a signed `sim` claim), requests with the right `X-Sim-Token`, the payment webhook and `/health`.
- The first version counted in Redis. That cost a network call on every request and part of the free Redis quota, for one server.

**Trade-off:** each server counts alone, so a second server needs Redis again. A fixed window allows a burst of up to 2x the limit across a window boundary. Per-user limits don't stop one attacker who registers many accounts.

## D17: Eval actors, off unless EVAL_MODE=true

**Choice:** `POST /api/eval/actors` has exactly the shape from the brief. Every call creates fresh accounts, so an earlier run can't leave used slots or old orders behind.
- The first restaurant is exactly at `near`, the others within about 1 km.
- Riders start offline and come online with their first location ping, so tests control who is nearest.

**Trade-off:** while the flag is on, anybody can create test accounts. They can't be admins and can't touch other accounts' data. Turn the flag off after the evaluation.

## D18: OpenAPI written by hand, served at /docs

**Choice:** one `src/openapi.ts` object served at `/openapi.json`, with Swagger UI at `/docs` loaded from a CDN. No generator dependency.
**Why:** the spec documents contracts we chose (payload shapes, the webhook signature, the SSE events, the idempotency header). A generated spec would only mirror the zod types and miss those rules.
**Trade-off:** it can drift from the code. `tests/idempotency.test.ts` checks that it is served, but not that it matches the routes.

## D19: Changes after the first full load test

**Problem:** the free MongoDB tier is the bottleneck (about 100-140 operations per second), and the simulation exposed B11.
**Choice (these replace the matching parts of D6, D8 and D10):**
- One 15 km search sorted by distance replaces the growing radius. The closest free rider still wins, with fewer round trips.
- A rider already asked is skipped for 2 minutes, not forever.
- The sweeper stops when no rider has a free slot.
- `riders:offer:<id>` in Redis says "this rider may have an offer". It is set before the offer is created and outlives it, so it can only save a read. Mongo stays the truth.
- Restaurant owner and location, and rider owner, are cached in memory because no route changes them.
- `REDIS_PREFIX` lets a load test run beside the live data.

**Trade-off:** if Redis loses a flag, that offer is invisible until it expires at 30s and is sent again. The in-memory caches grow with the number of restaurants and riders, and must be cleared if an edit route is added.


## D20: Dispatch at READY, from a queue, in batches

**Problem:** the brief wants riders searched for when the food is READY, by a worker and never inside the HTTP request.
**Choice:** marking an order READY pushes its id on a Redis list. One worker takes everything waiting (up to 50) and matches it together: read the orders, their offers and the free riders once, plan in memory (oldest order first, nearest rider with a free slot), then reserve every slot with its own conditional update and insert the offers.
- The plan is only a suggestion. The conditional update on the slot and the unique index on pending offers decide, so two servers matching at once are still safe.
- Declined and expired offers go back on the same queue.
- The queue may lose an id. The sweeper re-reads waiting orders from Mongo every 2 seconds, so an order is late at worst, not lost.
- A plain Redis list instead of BullMQ: no retries or job history are needed when the sweeper already covers them.

**Trade-off:** nearest rider per order is not the best total over the whole batch. It loads all free riders, which is fine for hundreds.

## D21: The restaurant can accept only a paid order

**Choice:** PLACED -> ACCEPTED needs `paymentStatus: PAID`, which only the signed webhook sets. Otherwise 409 `PAYMENT_REQUIRED`.
**Trade-off:** no cash on delivery, and cancelling a paid order does not refund it.
