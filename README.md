# Delivery backend

Food delivery backend: orders, restaurants, riders, dispatch, payments webhook, live tracking, AI support.

**Live:** https://delivery-backend-yja6.onrender.com (health: `/health`)
**Stack:** TypeScript, Express 5, Bun, MongoDB (Mongoose), Redis (ioredis), Zod, JWT.
**Docs:** [DECISIONS.md](DECISIONS.md) (design choices), [BROKE.md](BROKE.md) (real bugs and fixes), `/docs` (OpenAPI, coming).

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
| GROQ_MODEL | optional, defaults to a Llama model |
| RIDER_SPEED_KMH | optional, ETA speed, default 25 |

## Accounts
There is no seed data. Register users with `POST /api/auth/register` with role `customer`, `restaurant` or `rider`. Admin accounts can't be created through the API.

## What works
- Auth, roles, ownership checks. State machine for orders.
- Rider dispatch: nearest free rider, 30 s offers, capacity limits, sweeper for expiry and retries.
- Payment webhook: signature on raw bytes, replay protection, amount check.
- Live tracking over SSE with ETA.
- AI support endpoint with tool trace and a code-computed delay reason.

## Not done / known gaps
- Idempotency key on order creation.
- Rate limiting.
- OpenAPI docs at `/docs`.
- Tested at ~20 concurrent orders, not yet at 300 orders / 100 riders.

## AI usage

- **Building:** I used Claude (Claude Code) as a coding assistant. It drafted most of the routes, schemas and tests, and I typed them in, ran every test, and debugged the failures (see BROKE.md). I made the stack choices (TypeScript, Express, Bun, MongoDB, Redis) and the design calls recorded in DECISIONS.md.

- **At runtime:** the support endpoint (`POST /api/support/ask`) calls a Llama model hosted on Groq. It is limited to 3 read-only tools and cannot change any data. The delay reason is computed by code, not by the model.