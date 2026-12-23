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