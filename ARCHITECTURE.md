# Architecture

One Express server on Bun. MongoDB holds the truth, Redis holds what is fast-changing and safe to lose.

```mermaid
flowchart LR
  C[Customer] --> API
  R[Restaurant] --> API
  D[Rider] --> API
  P[Payment provider] -->|signed webhook| API
  subgraph Server[Express server]
    API[Routes: auth, roles, ownership] --> DIS[Dispatch]
    SW[Sweeper, every 2 s] --> DIS
  end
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
2. The restaurant accepts. Dispatch finds the closest online rider with a free slot, reserves the slot, and sends a 30 second offer.
3. The rider accepts or declines, or the offer expires. In the last two cases the slot is freed and the next rider is asked.
4. The restaurant marks it READY, the rider picks it up and delivers it, and the slot is freed.

Status moves only along `src/transitions.ts`: `PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED`, or `CANCELLED`.

## Data

| Store | What | Why there |
|---|---|---|
| Mongo: User, Restaurant, Rider, Order | accounts, slot counter, orders | must survive a crash |
| Mongo: Offer | one row per offer, unique index on pending offers per order | the database refuses a second live offer |
| Mongo: Event | append-only log per order | explains delays, audit trail |
| Mongo: WebhookEvent, IdempotencyKey | ids already seen, unique indexes | replays become no-ops |
| Redis: `riders:geo`, `riders:seen` | latest position, last ping | changes every few seconds, rebuilt by the next ping |
| Redis: `riders:offer:<id>`, `rl:*` | poll shortcut, rate limit counters | expire on their own |

## How races are prevented

Every contested change is one conditional update, and the database picks the winner.

| Race | Guard |
|---|---|
| 50 accepts of one offer | update needs `PENDING`, this rider, and not expired by DB time |
| two orders taking a rider's last slot | update needs `active < capacity` |
| two offers for one order | unique partial index |
| accept against expiry | both need `PENDING`, only one can flip it |
| the same webhook or order request twice | unique index on the event id or the key |

## Compared with larger systems

| Common practice at scale | What I did | Why |
|---|---|---|
| Match riders and orders in batches (Uber) | one order at a time, oldest first | simpler to prove correct; batching is the next step |
| Split the map into hexagon cells (Uber H3) | Redis GEO radius search | same result at this size, less state |
| Signed webhooks with timestamp and event id (Stripe) | the same pattern | it is the standard |
| Idempotency keys (Stripe) | the same, kept for 24 hours | safe client retries |
| Message queue for events | Event collection plus a sweeper | one less service to run |

## Load test

`BASE_URL=<live url> bun scripts/simulate.ts` against the deployed server on free Render, Atlas and Upstash tiers: 300 orders over 20 s, 100 riders with 2 slots each, about 5% cancelled.

- 300 of 300 orders ended correctly (285 delivered, 15 cancelled). No rider went above 2 orders, no slot leaked, no 5xx.
- Order to delivered: p50 78 s, p95 100 s, including 1 to 3 s of simulated cooking.
- It is slow at this load: reading an order took 3.7 s at p50 and changing a status 9.4 s. The limit is the free MongoDB tier, about 100-140 operations per second.
- With 30 orders and 10 riders the same calls took 0.3 s and 0.7 s.

## What I would do next

1. A paid MongoDB tier, which removes the measured bottleneck.
2. Push offers to riders instead of polling.
3. Run the sweeper in one worker process when there is more than one server.
4. A job that recomputes each rider's slot counter, in case of a crash between two writes.
