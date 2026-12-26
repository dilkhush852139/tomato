# Tomato Live: order dispatch and live tracking backend

Node.js, Express, MongoDB. API docs at `/docs`.

## Run
With Docker: `docker compose up --build`

Without Docker (Node 20+ and MongoDB running locally or on Atlas):

    npm ci
    cp .env.example .env    # set MONGO_URL if using Atlas
    npm start

Test: `npm test` (uses a local MongoDB; the `tomato_test` database is dropped).
Load test: `npm run simulate` with the server running. Options: `BASE_URL`, `ORDERS`, `RIDERS`, `SPREAD_S`.

## Architecture
    HTTP API -> MongoDB <- dispatch worker (reads the `jobs` queue)
       |                        
       +-> in-process event bus -> SSE /api/orders/:id/track

- `src/routes`: HTTP layer
- `src/services/dispatch.js`: durable queue worker, offers, recovery sweep
- `src/services/support.js`: grounded support answers and delay classification

## Order flow
PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED. ACCEPTED requires a successful payment.
Cancel: customer while PLACED; restaurant while PLACED or ACCEPTED; admin until pickup. Paid cancelled orders get `refund_due`.

## Request bodies
- Create order: `{"restaurantId", "items":[{"name","qty","price"}], "dropoff":{"lat","lng"}}` with `Idempotency-Key`. With no item prices, `total` is used (default 100).
- Status: `{"status":"ACCEPTED"}`
- Location: `{"lat","lng"}`

## Design answers
**Double assignment.** A rider slot is reserved with one conditional update (`held` size below `capacity`). An order holds at most one live offer, set only while it has no offer and no rider. Accept is one conditional update on that offer, so only one request can win. MongoDB updates to a single document are atomic.

**Accept after timeout.** The accept filter requires `expiresAt > now`, so it returns 409 `OFFER_EXPIRED`. The worker releases the slot and offers the order to the next nearest rider. After all nearby riders have been tried, a new round starts.

**Location writes.** Each ping is one indexed update of the latest position, with no history. 10,000 riders at 5 s is 2,000 writes/s. To scale: move live positions to Redis GEO, shard by city, and batch writes.

## Webhook
HMAC-SHA256 over `<t>.<raw body>`, constant-time compare, 5 minute window. A repeated event id returns 409. The amount must equal the order total.

## AI support
`POST /api/support/ask` with `{"question", "order_id"?}`. Order facts come only from the `get_order` tool, limited to the caller's orders. Set `LLM_API_KEY` and `LLM_MODEL` to let a model call that tool and phrase the answer. A reply that contradicts the real status is discarded. Without a key, or if the model fails, a rule-based answer is returned (`"source":"rules"`). `GET /api/ops/delays` (admin) classifies delay reasons.

## Deploy (Render + MongoDB Atlas)
1. Create an Atlas cluster, a database user, and allow access from `0.0.0.0/0`.
2. On Render choose New > Blueprint, select this repo, and fill in the variables.
3. Free instances sleep when idle: point an uptime monitor at `/health` every 5 to 10 minutes.

## Limits
- Run one instance: the SSE event bus is in memory. Use Redis pub/sub for more.
- Item prices come from the client because there is no menu service.
- ETA uses straight-line distance x 1.3 at 20 km/h and a 15 minute preparation estimate.
- `/api/eval/actors` is unauthenticated by design of the test hook. Turn `EVAL_ENABLED` off after evaluation.
