const str = { type: 'string' }, num = { type: 'number' };
const loc = { type: 'object', required: ['lat', 'lng'], properties: { lat: num, lng: num } };

function op(tag, summary, { body, secure = true, headers = [] } = {}, path) {
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ in: 'path', name: m[1], required: true, schema: str }))
    .concat(headers.map((name) => ({ in: 'header', name, required: true, schema: str })));
  return {
    tags: [tag], summary, parameters, security: secure ? [{ bearer: [] }] : [],
    ...(body && { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' }, example: body } } } }),
    responses: { 200: { description: 'Success' }, default: { description: 'Error: {"error":{"code","message","details"}}' } },
  };
}
const routes = [
  ['post', '/api/auth/register', 'Auth', 'Register', { secure: false, body: { role: 'customer', name: 'Asha', email: 'asha@example.com', password: 'password123', location: { lat: 23.02, lng: 72.57 } } }],
  ['post', '/api/auth/login', 'Auth', 'Log in', { secure: false, body: { email: 'asha@example.com', password: 'password123' } }],
  ['post', '/api/orders', 'Orders', 'Create order (customer)', { headers: ['Idempotency-Key'], body: { restaurantId: '<id>', items: [{ name: 'Thali', qty: 1, price: 180 }], dropoff: { lat: 23.03, lng: 72.58 } } }],
  ['get', '/api/orders/{id}', 'Orders', 'Get order with ETA'],
  ['post', '/api/orders/{id}/status', 'Orders', 'Move order: ACCEPTED, READY, PICKED_UP, DELIVERED, CANCELLED', { body: { status: 'ACCEPTED' } }],
  ['get', '/api/orders/{id}/track', 'Orders', 'SSE stream: "status" and "location" events. Also accepts ?token='],
  ['post', '/api/riders/{id}/location', 'Riders', 'Location ping every 5 s', { body: { lat: 23.02, lng: 72.57 } }],
  ['get', '/api/riders/{id}/offers', 'Riders', 'Pending offers'],
  ['post', '/api/riders/{id}/offers/{offerId}/accept', 'Riders', 'Accept an offer within 30 s'],
  ['post', '/api/payments/webhook', 'Payments', 'Signed payment webhook', { secure: false, headers: ['X-Signature'], body: { id: 'evt_1', type: 'payment.succeeded', data: { order_id: '<id>', amount: 180 } } }],
  ['post', '/api/support/ask', 'Support', 'Ask about an order', { body: { question: 'Where is my order?' } }],
  ['get', '/api/ops/delays', 'Ops', 'Delay reasons (admin)'],
  ['post', '/api/eval/actors', 'Eval', 'Create test actors (EVAL_ENABLED=true)', { secure: false, body: { riders: 2, restaurants: 1, customers: 1, near: { lat: 23.02, lng: 72.57 }, rider_capacity: 2 } }],
];
const paths = {};
for (const [method, path, tag, summary, opts] of routes) (paths[path] ||= {})[method] = op(tag, summary, opts, path);

module.exports = {
  openapi: '3.0.3',
  info: { title: 'Tomato Live API', version: '1.0.0' },
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
  paths,
};
