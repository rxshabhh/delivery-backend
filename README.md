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
| SIM_TOKEN | optional, requests with this value in `X-Sim-Token` skip the rate limit |
| EVAL_MODE | optional, `true` turns on `/api/eval/actors` |
| REDIS_PREFIX | optional, separates load-test keys from live keys |

## Load test
`bun scripts/simulate.ts` runs 300 orders and 100 riders and checks the results. Set `BASE_URL` for another server. It creates real rows, so use a separate database. Results are in [ARCHITECTURE.md](ARCHITECTURE.md#load-test).

## Accounts
Demo logins, all with password `demo-password`: `customer@demo.test`, `restaurant@demo.test`, `rider@demo.test`. `bun scripts/seed.ts` creates them.

You can also register with `POST /api/auth/register`. Admins can't register: the seed script makes one only when `SEED_ADMIN_PASSWORD` is set, and that password is not published.

## What works
- Auth, roles, ownership checks. State machine for orders.
- Rider dispatch: nearest free rider, 30 s offers, capacity limits, sweeper for expiry and retries.
- Payment webhook: signature on raw bytes, replay protection, amount check.
- Live tracking over SSE with ETA.
- AI support endpoint with tool trace and a code-computed delay reason.
- Idempotency key on order creation, rate limiting, OpenAPI docs.

## Known gaps
- The contract for `/api/eval/actors` and the support tool names are my own, because the official ones were not available.
- Responses take seconds at 300 orders and 100 riders. The free MongoDB tier is the limit.
- A crash between two writes can leave a rider's slot counter wrong.

## AI usage

- **Building:** I used Claude (Claude Code) as a coding assistant. It drafted most of the routes, schemas and tests, and I typed them in, ran every test, and debugged the failures (see BROKE.md). It wrote these directly into the project: the idempotency key, rate limiter, OpenAPI docs, eval endpoint, load simulator, the load-test fixes (B11, B12) and ARCHITECTURE.md. I made the stack choices (TypeScript, Express, Bun, MongoDB, Redis) and the design calls recorded in DECISIONS.md.

- **What the AI got wrong:** its rider search only looked at ACCEPTED orders, so an order that became READY first was stuck forever (B11, found by the load simulation). It also set a default Groq model that my account doesn't have, which broke support on the live server only (B13).
- **At runtime:** the support endpoint (`POST /api/support/ask`) calls the `openai/gpt-oss-20b` model hosted on Groq. It is limited to 3 read-only tools and cannot change any data. The delay reason is computed by code, not by the model.