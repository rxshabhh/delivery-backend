## B1: Bad request body returned 500
**Symptom:** register with a 3-character password returned 500 INTERNAL.
**Cause:** zod throws ZodError, and the error handler only knew AppError.
**Fix:** added a ZodError branch that returns 400 VALIDATION_ERROR with the issues in details.

## B2: Render deploy crash loop, Mongo unreachable
**Symptom:** the live service kept exiting with status 1 (MongooseServerSelectionError), and UptimeRobot showed it down. Local `bun run dev` also stopped connecting.
**Cause:** the Atlas IP access list only had my two home IPs, so Render's IPs were blocked. My home IP had also changed.
**Fix:** added 0.0.0.0/0 to Atlas Network Access. Connections still need the DB username and password.
**Lesson:** the app exits with a clear error when Mongo is down (`process.exit(1)`), so the cause was visible in the Render logs within a minute.

## B3: req.params.id type error
**Symptom:** TypeScript rejected `getOrderFor(user, req.params.id)`.
**Cause:** this @types/express version types route params as `string | string[] | undefined`.
**Fix:** cast with `as string`. Safe because the route path is `/:id`, which is always one string.

## B4: Rider "online" succeeded but location said "Go online first"
**Symptom:** /online returned true, then /location returned 409.
**Cause:** REDIS_URL used a restricted Redis user (NOPERM on GEOADD). ioredis pipeline().exec() resolves with per-command errors instead of throwing, so the failed write was silent.
**Fix:** use the full-access Redis credentials, and wrap pipelines in execOrThrow so any failed command becomes a 500.

## B5: Race test cleanup hook timed out
**Symptom:** `bun test` showed 2 passing tests and one "(unnamed)" failure: "a beforeEach/afterEach hook timed out".
**Cause:** the `afterAll` cleanup cancelled 21 orders one after another. Each cancel makes several DB calls, so the total passed Bun's default 5-second hook timeout. The two real tests had already passed.
**Fix:** cancel the orders in parallel with `Promise.all` and set an explicit 60 second timeout on the hook.

## B6: Old events had no reason
**Symptom:** `OFFER_EXPIRED` events in Atlas showed only `riderId` with no `reason`.
**Cause:** those events were written by the first version of `expireOffer` in `sweeper.ts`, before it moved to `capacity.ts` and learned about reasons (timeout, order_cancelled, rider_offline).
**Fix:** none needed for new events. Filter with `{ "data.reason": { $exists: true } }` to see the current ones.

## B7: Stale offers blocked testing and held rider slots
**Symptom:** after running dispatch tests, the rider's offer list was empty and new orders got no offer.
**Cause:** an offer that nobody accepts stayed PENDING in the DB, and kept the rider's slot reserved (`active: 2` on a capacity of 2). The list endpoint hides expired offers, and dispatch saw a full rider. Nothing released the slot, because the expiry sweeper didn't exist yet.
**Fix:** added the sweeper. Every 2 seconds it flips overdue offers to EXPIRED with one conditional update, frees the slot, and re-offers the order. It also retries waiting orders oldest first.

## B8: Rider routes returned 404 "Route not found"
**Symptom:** every call to `/api/riders/...` returned `NOT_FOUND`.
**Cause:** `riders.ts` was imported in `index.ts`, but the line `app.use("/api/riders", riderRouter)` was missing, so Express never mounted it.
**Fix:** added the mount line above `notFound`. Lesson: when a route 404s, check the mount before the handler.


## B9: Malformed JSON returned 500 instead of 400
**Symptom:** sending a broken body (for example `{\`) returned `500 INTERNAL`, and the server log showed a `SyntaxError` stack trace.
**Cause:** `express.json()` throws an error with `type: "entity.parse.failed"` before any route runs. `errorHandler` only knew `AppError` and `ZodError`, so it fell through to the 500 branch.
**Fix:** added a branch that maps `entity.parse.failed` to `400 BAD_JSON`. Found by accident, when PowerShell mangled the quotes in a curl command.


## B10: Race test cleanup failed with ECONNRESET
**Symptom:** `bun test` showed 21 passes and one failure marked "(unnamed)". The race tests themselves passed, but the cleanup hook failed with `ECONNRESET` on a cancel request.
**Cause:** the `afterAll` hook cancelled all ~20 orders at the same moment. One connection to the server was dropped under that burst, and the hook threw, which failed the whole run.
**Fix:** cancel the orders one at a time, and catch errors so a failed cleanup logs a warning and doesn't fail the run. The rider's slots still come back, because the sweeper and the cancel path release them.

## B11: Orders that became READY before a rider accepted were stuck forever
**Symptom:** in the load simulation 5 of 30 orders never finished. They were `READY`, had no rider and no offer. The database held 191 such orders from earlier runs.
**Cause:** `dispatchOrder` and the sweeper only looked at `ACCEPTED` orders. If the kitchen was faster than the rider search, the order left that status and nobody searched for it again. The small tests never hit it because a rider was always free.
**Fix:** both now treat `ACCEPTED` and `READY` as "needs a rider" (one shared `NEEDS_RIDER` list). A rider who missed an offer can also be asked again after 2 minutes, so an order can't run out of riders.

## B12: Load test was slow because the free MongoDB tier allows about 100-140 operations per second
**Symptom:** with 300 orders and 100 riders some orders were not finished after 2 minutes, although nothing was wrong with the data.
**Cause:** measured each store alone: Mongo stayed at about 100-140 ops/s with 10 or 80 parallel requests, Redis did 634. Riders polling for offers and re-reading facts that never change used most of the Mongo budget.
**Fix:** a Redis flag answers empty offer polls without Mongo, rider and restaurant ownership is cached in memory, the rider search is one query instead of up to four, and the sweeper works in batches of 10. The full run then passed every check.


## B13: Support endpoint returned 502 on Render but worked locally
**Symptom:** `/api/support/ask` worked on my machine and returned `502 LLM_ERROR` on the live server.
**Cause:** the default model name in the code was not available on my Groq account. Locally `GROQ_MODEL` was set in `.env`, so the bad default was never used. Render did not have that variable. The error hid the reason, so a wrong key was suspected first.
**Fix:** the 502 now includes the upstream status, which showed 404 (model not found) and not 401 (bad key). The default is now a model the account has.


## B14: Parts of the API were built on a guessed contract
**Symptom:** the first deployed version passed all its own tests, but checked against the official brief it had the wrong webhook path, a bare array for offers, `_id` instead of `id`, a dispatch that started before the food was ready, and orders accepted without payment.
**Cause:** I didn't have the exact contract when I built those parts, and my tests checked my own guesses.
**Fix:** changed the API to the brief and added `tests/contract.test.ts`, which uses only the calls and shapes written there.

## B15: Orders waited 42 seconds for a rider, and some were offered twice
**Symptom:** a run of 300 orders in 60 seconds passed every check, but the event log showed a median of 42 s from READY to the first offer. 37 orders got a second offer although only 3 offers had expired.
**Cause:** two things. Each order was matched alone with about 7 database calls in a row, and parallel searches fought over the same nearest riders. And accepting takes two writes (the offer, then the order): a sweep between them saw no pending offer and no rider, so it asked somebody else. The second rider got a 409, so no order was ever assigned twice.
**Fix:** the worker matches a whole batch with a few calls (D20), and an offer accepted in the last minute counts as live. Same load: 11 s and 1 repeated offer.

## B16: Support said a delivered order was "on the way"
**Symptom:** the contract test asked "where is my order?" about a DELIVERED order. The answer was "your rider is online and active, so the order is on the way".
**Cause:** the model chose to call only `get_rider_status`, never saw the order status, and filled the gap itself. The old check only wanted some successful tool call.
**Fix:** the server always runs `get_order` and `get_order_events` before the model answers. An answer that doesn't name the real status, or contradicts it, is replaced by a sentence built from the order.
