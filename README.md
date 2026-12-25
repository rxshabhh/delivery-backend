# Delivery backend

Food delivery backend: orders, restaurants, riders, dispatch, payments webhook, live tracking, AI support.

**Live:** https://delivery-backend-yja6.onrender.com (health: `/health`)
**Stack:** TypeScript, Express 5, Bun, MongoDB (Mongoose), Redis (ioredis), Zod, JWT.
**Docs:** [DECISIONS.md](DECISIONS.md) (design choices), [ARCHITECTURE.md](ARCHITECTURE.md) (diagram, data, trade-offs), [BROKE.md](BROKE.md) (real bugs and fixes), `/docs` (OpenAPI).

## Run locally
1. `bun install`
2. Copy `.env.example` to `.env` and fill the values (no quotes).
3. `bun run dev` (server on port 3000)
4. `bun test` (the server must be running; tests hit it over HTTP)

## Environment variables
| Name | What |
|---|---|
| PORT | server port, default 3000 |
| MONGODB_URL | MongoDB connection string |
| REDIS_URL | Redis connection string |
| JWT_SECRET | signs login tokens |
| WEBHOOK_SECRET | verifies payment webhook signatures |
| GROQ_API_KEY | support assistant |
| GROQ_MODEL | optional, default `openai/gpt-oss-20b` |
| RIDER_SPEED_KMH | optional, ETA speed, default 25 |
| RATE_LIMIT_PER_MIN | optional, requests per minute per user, default 600, `0` = off |
| SIM_TOKEN | optional, requests with this value in `X-Sim-Token` skip the rate limit (accounts from `/api/eval/actors` always do) |
| EVAL_MODE | `true` turns on the test hook `POST /api/eval/actors` |
| REDIS_PREFIX | optional, separates load-test keys from live keys |

## API in short
Full spec at `/docs`.

| Call | Who | Notes |
|---|---|---|
| `POST /api/orders` | customer | `Idempotency-Key` header makes retries safe |
| `GET /api/orders/:id` | owner | includes `id`, `status`, `total` (paise) |
| `POST /api/orders/:id/status` | by role | `{"status": "ACCEPTED"}`; accepting needs a paid order, else 409 `PAYMENT_REQUIRED` |
| `GET /api/orders/:id/track` | owner | live tracking, see below |
| `POST /api/riders/:id/location` | rider | `{"lat", "lng"}` every 5 s. The first ping brings the rider online, 60 s of silence takes them offline |
| `GET /api/riders/:id/offers` | rider | `{"offers": [{"offer_id", "order_id"}]}` |
| `POST /api/riders/:id/offers/:offerId/accept` | rider | 409 after 30 s |
| `POST /api/payments/webhook` | provider | `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>` |
| `POST /api/support/ask` | owner | `{"order_id", "question"}` |
| `GET /api/support/delays` | admin | open orders with their delay reason |
| `POST /api/eval/actors` | test hook | only when `EVAL_MODE=true` |

**Live tracking** is Server-Sent Events: `curl -N -H "Authorization: Bearer <token>" <url>/api/orders/<id>/track`. Each `update` event is `{"orderId", "status", "riderId", "riderLocation": {"lat", "lng"}, "etaSeconds"}`, sent when something changed. The stream closes when the order is delivered or cancelled.

## Load test
`bun scripts/simulate.ts` runs 300 orders and 100 riders and checks the results. Set `BASE_URL` for another server and `SPREAD_S=120` to spread the orders over 2 minutes. `WEBHOOK_SECRET` must match the server's. It creates real rows, so use a separate database. Results are in [ARCHITECTURE.md](ARCHITECTURE.md#load-test).

## Accounts
Demo logins, all with password `demo-password`: `customer@demo.test`, `restaurant@demo.test`, `rider@demo.test`. `bun scripts/seed.ts` creates them.

You can also register with `POST /api/auth/register`. Admins can't register: the seed script makes one only when `SEED_ADMIN_PASSWORD` is set, and that password is not published.

## What works
- Auth, roles, ownership checks. State machine for orders.
- Rider dispatch: a queue worker offers READY orders to the nearest free rider for 30 s, with capacity limits and a sweeper for expiry and retries.
- Payment webhook: signature on raw bytes, replay protection, amount check. An order can only be accepted once it is paid.
- Live tracking over SSE with ETA.
- AI support endpoint with tool trace and a code-computed delay reason. If the model is down, the answer is built from the order itself.
- Delay reasons of all open orders for ops.
- Idempotency key on order creation, rate limiting, OpenAPI docs.

## Known gaps
- Responses take seconds under heavy load. The free MongoDB tier is the limit.
- The rate limiter and the caches live in one server's memory. A second server needs the limiter in Redis.
- A crash between two writes can leave a rider's slot counter wrong.

## AI usage

- **Building:** I used Claude (Claude Code) as a coding assistant. It drafted the routes, schemas and tests, and I typed them in, ran every test, and debugged the failures (see BROKE.md). It ran the load tests. I made the stack choices (TypeScript, Express, Bun, MongoDB, Redis) and the main design calls (D1 to D14). Claude proposed D15 to D21.

- **What the AI got wrong:** its rider search only looked at ACCEPTED orders, so an order that became READY first was stuck forever (B11, found by the load simulation). It also set a default Groq model that my account doesn't have, which broke support on the live server only (B13). Its dispatch could offer an order again while the first rider's accept was still being saved (B15).
- **At runtime:** the support endpoint (`POST /api/support/ask`) calls the `openai/gpt-oss-20b` model hosted on Groq. It is limited to 3 read-only tools and cannot change any data. The delay reason is computed by code, not by the model.