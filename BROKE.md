## B1: Bad request body returned 500
**Symptom:** register with a 3-character password returned 500 INTERNAL.
**Cause:** zod throws ZodError, and the error handler only knew AppError.
**Fix:** added a ZodError branch that returns 400 VALIDATION_ERROR with the issues in details.