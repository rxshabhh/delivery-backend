# Architecture

One Express server on Bun. MongoDB holds the truth, Redis holds what is fast-changing and safe to lose.

```mermaid
flowchart LR
  C[Customer] --> API
  R[Restaurant] --> API
  D[Rider] --> API
  P[Payment provider] -->|signed webhook| API
  subgraph Server[Express server]
    API[Routes: auth, roles, ownership]
    W[Dispatch worker] --> DIS[Batch matching]
    SW[Sweeper, every 2 s] --> DIS
  end
  API -->|order id| Q[(Redis queue)]
  Q --> W
  API --> M[(MongoDB)]
  DIS --> M
  SW --> M
  API --> RD[(Redis)]
  DIS --> RD
  SW --> RD
  API -->|3 read-only tools| G[Groq LLM]
```

## Life of an order

1. The customer places it. The server computes the total. An `Idempotency-Key` makes retries safe.
2. The payment webhook marks it PAID. Only then can the restaurant accept it.
3. The restaurant marks it READY. The request only puts the order id on the queue and returns.
4. The worker finds the closest online rider with a free slot, reserves the slot, and sends a 30 second offer.
5. The rider accepts or declines, or the offer expires. In the last two cases the slot is freed and the next rider is asked.
6. The rider picks it up and delivers it, and the slot is freed.

Status moves only along `src/transitions.ts`: `PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED`, or `CANCELLED`.

## Data

| Store | What | Why there |
|---|---|---|
| Mongo: User, Restaurant, Rider, Order | accounts, slot counter, orders | must survive a crash |
| Mongo: Offer | one row per offer, unique index on pending offers per order | the database refuses a second live offer |
| Mongo: Event | append-only log per order | explains delays, audit trail |
| Mongo: WebhookEvent, IdempotencyKey | ids already seen, unique indexes | replays become no-ops |
| Redis: `riders:geo`, `riders:seen` | latest position, last ping | changes every few seconds, rebuilt by the next ping |
| Redis: `dispatch:queue` | order ids waiting for the worker | a lost id is found again by the sweeper |
| Redis: `riders:offer:<id>` | poll shortcut | expires on its own |

## How races are prevented

Every contested change is one conditional update, and the database picks the winner.

| Race | Guard |
|---|---|
| 50 accepts of one offer | update needs `PENDING`, this rider, and not expired by DB time |
| two orders taking a rider's last slot | update needs `active < capacity` |
| two offers for one order | unique partial index |
| accept against expiry | both need `PENDING`, only one can flip it. A late accept gets 409 |
| a sweep while an accept is being saved | an offer accepted in the last minute still counts as live |
| the same webhook or order request twice | unique index on the event id or the key |

## Compared with larger systems

| Common practice at scale | What I did | Why |
|---|---|---|
| Match riders and orders in batches (Uber) | batches of up to 50, oldest order first, each gets its nearest free rider | few database calls; a global optimum is the next step |
| Split the map into hexagon cells (Uber H3) | Redis GEO radius search | same result at this size, less state |
| Signed webhooks with timestamp and event id (Stripe) | the same pattern | it is the standard |
| Idempotency keys (Stripe) | the same, kept for 24 hours | safe client retries |
| Message broker (Kafka, SQS) | a Redis list plus a sweeper | one less service to run |

## Load test

`SPREAD_S=120 bun scripts/simulate.ts`: 300 orders over 2 minutes, 100 moving riders with 2 slots each, about 5% cancelled. Server on my laptop, free Atlas and Upstash tiers.

- 300 of 300 orders ended correctly (282 delivered, 18 cancelled). 0 double assignments, no rider above 2 orders, no slot leaked, no 5xx.
- READY to first offer: p50 1.8 s, p95 3.3 s, max 4.5 s.
- Order to delivered: p50 10.3 s, p95 12.7 s, including 1 to 3 s of simulated cooking.
- Changing a status took 0.37 s at p50, reading an order 0.08 s.

The same run against the live Render server passed every check too: 283 delivered, 17 cancelled, 0 double assignments, no 5xx, order to delivered p50 9.9 s and p95 12.7 s.

The same 300 orders in 60 seconds (laptop) also pass every check, but the first offer then takes 11 s at p50. The limit is the free MongoDB tier, measured at about 100-140 operations per second.

## What I would do next

1. A paid MongoDB tier, which removes the measured bottleneck.
2. Push offers to riders instead of polling.
3. Run the worker and the sweeper in their own process when there is more than one server.
4. A job that recomputes each rider's slot counter, in case of a crash between two writes.
