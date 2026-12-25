// Hand-written OpenAPI 3 description of the API. Paths and shapes follow the official brief.

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const json = (schema: unknown) => ({ "application/json": { schema } })
const err = (description: string) => ({ description, content: json(ref("Error")) })
const secured = [{ bearerAuth: [] }]
const idParam = { name: "id", in: "path", required: true, schema: { type: "string" }, description: "Mongo ObjectId" }

const loc = { type: "object", required: ["lat", "lng"], properties: { lat: { type: "number", minimum: -90, maximum: 90 }, lng: { type: "number", minimum: -180, maximum: 180 } } }

export const openapi = {
    openapi: "3.0.3",
    info: {
        title: "Delivery backend",
        version: "1.0.0",
        description: [
            "Food delivery backend: orders, restaurants, riders, dispatch, payment webhook, live tracking, AI support.",
            "",
            "All errors use one shape: `{ error: { code, message, details } }`.",
            "Send `Authorization: Bearer <token>` (from /api/auth/register or /login).",
            "Rate limit: 600 requests per minute per user (RATE_LIMIT_PER_MIN). 429 carries `Retry-After`. The load simulator (`X-Sim-Token`) and accounts from /api/eval/actors are exempt.",
            "Money is integer paise. Order state machine: PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED, and CANCELLED from PLACED/ACCEPTED (customer, restaurant, admin) or READY (admin). The restaurant can accept only after the payment webhook marked the order PAID; riders are searched for when the order is READY.",
            "Request bodies also accept snake_case names (restaurant_id, delivery_location, quantity, order_id)."
        ].join("\n")
    },
    servers: [{ url: "/" }],
    components: {
        securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
        schemas: {
            Error: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, details: {} } } } },
            Location: loc,
            AuthResult: { type: "object", properties: { token: { type: "string" }, user: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, email: { type: "string" }, role: { type: "string", enum: ["customer", "restaurant", "rider", "admin"] } } } } },
            OrderItem: { type: "object", required: ["name", "price", "qty"], properties: { name: { type: "string" }, price: { type: "integer", description: "paise per unit" }, qty: { type: "integer", minimum: 1 } } },
            Order: {
                type: "object",
                properties: {
                    id: { type: "string" }, customerId: { type: "string" }, restaurantId: { type: "string" }, riderId: { type: "string", nullable: true },
                    status: { type: "string", enum: ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"] },
                    paymentStatus: { type: "string", enum: ["PENDING", "PAID"] },
                    items: { type: "array", items: ref("OrderItem") },
                    total: { type: "integer", description: "paise, computed by the server" },
                    deliveryLoc: loc
                }
            },
            Offer: { type: "object", properties: { id: { type: "string" }, orderId: { type: "string" }, riderId: { type: "string" }, status: { type: "string", enum: ["PENDING", "ACCEPTED", "EXPIRED", "DECLINED"] }, expiresAt: { type: "string", format: "date-time" } } },
            Rider: { type: "object", properties: { id: { type: "string" }, userId: { type: "string" }, capacity: { type: "integer" }, active: { type: "integer" }, online: { type: "boolean" } } }
        }
    },
    paths: {
        "/health": {
            get: { tags: ["System"], summary: "Liveness and dependency check", responses: { 200: { description: "ok", content: json({ type: "object", properties: { status: { type: "string" }, db: { type: "string" }, redis: { type: "string" }, llm: { type: "string", description: "configured or missing" } } }) } } }
        },
        "/api/auth/register": {
            post: {
                tags: ["Auth"], summary: "Create an account (admin cannot be self-registered)",
                requestBody: { required: true, content: json({ type: "object", required: ["name", "email", "password", "role"], properties: { name: { type: "string", minLength: 2 }, email: { type: "string", format: "email" }, password: { type: "string", minLength: 8 }, role: { type: "string", enum: ["customer", "restaurant", "rider"] } } }) },
                responses: { 201: { description: "Created", content: json(ref("AuthResult")) }, 400: err("Validation error"), 409: err("Email already registered") }
            }
        },
        "/api/auth/login": {
            post: {
                tags: ["Auth"], summary: "Log in",
                requestBody: { required: true, content: json({ type: "object", required: ["email", "password"], properties: { email: { type: "string" }, password: { type: "string" } } }) },
                responses: { 200: { description: "OK", content: json(ref("AuthResult")) }, 401: err("Invalid email or password") }
            }
        },
        "/api/auth/me": { get: { tags: ["Auth"], summary: "Who am I", security: secured, responses: { 200: { description: "id and role" }, 401: err("Missing or invalid token") } } },
        "/api/restaurants": {
            post: {
                tags: ["Restaurants"], summary: "Create a restaurant (role restaurant)", security: secured,
                requestBody: { required: true, content: json({ type: "object", required: ["name", "loc"], properties: { name: { type: "string" }, loc: loc } }) },
                responses: { 201: { description: "Created" }, 403: err("Wrong role") }
            }
        },
        "/api/orders": {
            post: {
                tags: ["Orders"], summary: "Place an order (role customer)", security: secured,
                description: "Send an `Idempotency-Key` header to make retries safe: same key and same body returns the same order (200, `Idempotent-Replayed: true`); same key with a different body returns 422.",
                parameters: [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", maxLength: 200 } }],
                requestBody: { required: true, content: json({ type: "object", required: ["restaurantId", "items", "deliveryLoc"], properties: { restaurantId: { type: "string" }, items: { type: "array", minItems: 1, items: ref("OrderItem") }, deliveryLoc: loc } }) },
                responses: { 201: { description: "Created", content: json(ref("Order")) }, 200: { description: "Replay of an earlier request with the same Idempotency-Key", content: json(ref("Order")) }, 404: err("Restaurant not found"), 409: err("The first request with this key did not finish in time"), 422: err("Key reused with a different body") }
            }
        },
        "/api/orders/{id}": {
            get: { tags: ["Orders"], summary: "Get an order (customer owner, restaurant owner, assigned rider or admin)", security: secured, parameters: [idParam], responses: { 200: { description: "OK", content: json(ref("Order")) }, 403: err("Not your order"), 404: err("Not found") } }
        },
        "/api/orders/{id}/status": {
            post: {
                tags: ["Orders"], summary: "Move an order to the next status", security: secured, parameters: [idParam],
                description: "Allowed transitions and roles come from one table. A conditional update guarantees only one concurrent request wins.",
                requestBody: { required: true, content: json({ type: "object", required: ["status"], properties: { status: { type: "string", enum: ["ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"] } } }) },
                responses: { 200: { description: "Updated order", content: json(ref("Order")) }, 403: err("Role cannot make this change"), 409: err("Illegal transition, not paid yet (PAYMENT_REQUIRED), or status changed meanwhile") }
            }
        },
        "/api/orders/{id}/track": {
            get: { tags: ["Orders"], summary: "Live tracking (Server-Sent Events)", security: secured, parameters: [idParam], description: "`event: update` with `{orderId,status,riderId,riderLocation,etaSeconds}` whenever something changes. Ends on DELIVERED or CANCELLED.", responses: { 200: { description: "text/event-stream", content: { "text/event-stream": { schema: { type: "string" } } } } } }
        },
        "/api/riders/me": { get: { tags: ["Riders"], summary: "My rider record (role rider)", security: secured, responses: { 200: { description: "OK", content: json(ref("Rider")) } } } },
        "/api/riders/{id}/online": { post: { tags: ["Riders"], summary: "Go online at a location (optional, a location ping does the same)", security: secured, parameters: [idParam], requestBody: { required: true, content: json(loc) }, responses: { 200: { description: "online" } } } },
        "/api/riders/{id}/location": { post: { tags: ["Riders"], summary: "Position ping (every 5 s). The first one brings the rider online, 60 s of silence takes them offline", security: secured, parameters: [idParam], requestBody: { required: true, content: json(loc) }, responses: { 200: { description: "ok" } } } },
        "/api/riders/{id}/offline": { post: { tags: ["Riders"], summary: "Go offline (releases pending offers)", security: secured, parameters: [idParam], responses: { 200: { description: "offline" } } } },
        "/api/riders/{id}/offers": { get: { tags: ["Riders"], summary: "Offers waiting for this rider (30 s each)", security: secured, parameters: [idParam], responses: { 200: { description: "OK", content: json({ type: "object", properties: { offers: { type: "array", items: { type: "object", properties: { offer_id: { type: "string" }, order_id: { type: "string" } } } } } }) } } } },
        "/api/riders/{id}/offers/{offerId}/accept": { post: { tags: ["Riders"], summary: "Accept an offer", security: secured, parameters: [idParam, { name: "offerId", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "Accepted", content: json(ref("Offer")) }, 409: err("Expired or taken") } } },
        "/api/riders/{id}/offers/{offerId}/decline": { post: { tags: ["Riders"], summary: "Decline an offer (the next rider is asked)", security: secured, parameters: [idParam, { name: "offerId", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "Declined" }, 409: err("No longer pending") } } },
        "/api/payments/webhook": {
            post: {
                tags: ["Payments"], summary: "Payment provider webhook",
                description: "Header `X-Signature: t=<unix seconds>,v1=<hex>` where v1 = HMAC-SHA256(WEBHOOK_SECRET, \"<t>.<raw body>\"). Timestamp must be within 5 minutes. A repeated event id is a no-op (200, duplicate true). The amount must equal the order total in paise, else 422.",
                parameters: [{ name: "X-Signature", in: "header", required: true, schema: { type: "string" } }],
                requestBody: { required: true, content: json({ type: "object", required: ["id", "type", "data"], properties: { id: { type: "string" }, type: { type: "string", example: "payment.succeeded" }, data: { type: "object", properties: { order_id: { type: "string" }, amount: { type: "integer", description: "paise" } } } } }) },
                responses: { 200: { description: "Processed or duplicate" }, 401: err("Bad signature or old timestamp"), 422: err("Amount mismatch") }
            }
        },
        "/api/support/ask": {
            post: {
                tags: ["Support"], summary: "Ask the AI support assistant about an order", security: secured,
                description: "The model can only call 3 read-only tools (get_order, get_rider_status, get_order_events) and answers from their results. The response includes the tool-call trace. `delayReason` is computed by the server from event timestamps: restaurant_slow, no_rider_available, rider_slow, payment_pending, or null. If the model is unavailable, the answer is built from the order itself (`source: order_data`).",
                requestBody: { required: true, content: json({ type: "object", required: ["question"], properties: { order_id: { type: "string", description: "optional for customers: defaults to their latest order" }, question: { type: "string", maxLength: 500 } } }) },
                responses: { 200: { description: "OK", content: json({ type: "object", properties: { answer: { type: "string" }, source: { type: "string", enum: ["llm", "order_data"] }, status: { type: "string" }, delayReason: { type: "string", nullable: true }, trace: { type: "array", items: { type: "object", properties: { tool: { type: "string" }, input: {}, output: {}, isError: { type: "boolean" } } } } } }) }, 400: err("Missing question or order_id"), 403: err("Not your order") }
            }
        },
        "/api/support/delays": {
            get: { tags: ["Support"], summary: "Delay reasons of all open orders from the last day (role admin)", security: secured, responses: { 200: { description: "{ open_orders, counts, delayed: [{ order_id, status, delay_reason }] }" }, 403: err("Wrong role") } }
        },
        "/api/eval/actors": {
            post: {
                tags: ["Evaluation"], summary: "Create fresh test actors with tokens (only when EVAL_MODE=true)",
                requestBody: { required: true, content: json({ type: "object", properties: { riders: { type: "integer", maximum: 1000 }, restaurants: { type: "integer", maximum: 200 }, customers: { type: "integer", maximum: 1000 }, near: loc, rider_capacity: { type: "integer", default: 2 } } }) },
                responses: { 200: { description: "Rider ids work in /api/riders/{id}, restaurant ids in the order body", content: json({ type: "object", properties: {
                    riders: { type: "array", items: { type: "object", properties: { id: { type: "string" }, token: { type: "string" }, capacity: { type: "integer" } } } },
                    restaurants: { type: "array", items: { type: "object", properties: { id: { type: "string" }, token: { type: "string" } } } },
                    customers: { type: "array", items: { type: "object", properties: { id: { type: "string" }, token: { type: "string" } } } }
                } }) }, 400: err("Validation error") }
            }
        }
    }
}

// Swagger UI loaded from a CDN, so there is no extra dependency
export const docsHtml = `<!doctype html>
<html><head><meta charset="utf-8"><title>Delivery backend API</title>
<link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css"></head>
<body><div id="ui"></div>
<script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({ url: "/openapi.json", dom_id: "#ui" })</script>
</body></html>`
