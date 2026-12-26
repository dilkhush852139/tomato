// Usage: BASE_URL=... ORDERS=200 RIDERS=100 SPREAD_S=60 npm run simulate  (server needs EVAL_ENABLED=true)
const crypto = require('crypto');
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const ORDERS = +process.env.ORDERS || 200, RIDERS = +process.env.RIDERS || 100, SPREAD = (+process.env.SPREAD_S || 60) * 1000;
const center = { lat: 23.0225, lng: 72.5714 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = () => ({ lat: center.lat + (Math.random() - 0.5) * 0.02, lng: center.lng + (Math.random() - 0.5) * 0.02 });

async function api(path, token, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
    body: typeof body === 'string' ? body : body && JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw Object.assign(new Error(`${path} ${res.status} ${json.error?.code}`), { status: res.status });
  return json;
}

(async () => {
  const a = await api('/api/eval/actors', '', { riders: RIDERS, restaurants: 10, customers: 50, near: center, rider_capacity: 2 });
  const assigned = new Map(), load = new Map(), violations = [], errors = [];
  let delivered = 0, running = true;
  const status = (id, token, s) => api(`/api/orders/${id}/status`, token, { status: s });
  const restaurantOf = new Map();

  async function rider(r) {
    let pos = jitter(), lastPing = 0;
    while (running) {
      try {
        if (Date.now() - lastPing > 5000) { lastPing = Date.now(); await api(`/api/riders/${r.id}/location`, r.token, pos); }
        for (const o of (await api(`/api/riders/${r.id}/offers`, r.token)).offers) {
          await api(`/api/riders/${r.id}/offers/${o.offer_id}/accept`, r.token, {});
          if (assigned.has(o.order_id)) violations.push(`order ${o.order_id} assigned twice`);
          assigned.set(o.order_id, r.id);
          load.set(r.id, (load.get(r.id) || 0) + 1);
          if (load.get(r.id) > r.capacity) violations.push(`rider ${r.id} over capacity`);
          deliver(r, o.order_id).catch((e) => errors.push(e.message));
        }
      } catch (e) { if (e.status !== 409) errors.push(e.message); }
      await sleep(1000);
    }
  }
  async function deliver(r, id) {
    await sleep(1000 + Math.random() * 2000);
    await status(id, r.token, 'PICKED_UP');
    await sleep(1000 + Math.random() * 2000);
    // Count the slot as free before the server can offer it again
    load.set(r.id, load.get(r.id) - 1);
    await status(id, r.token, 'DELIVERED');
    delivered++;
  }
  async function order(i) {
    await sleep(Math.random() * SPREAD);
    const c = a.customers[i % a.customers.length], rest = a.restaurants[i % a.restaurants.length];
    const o = await api('/api/orders', c.token, { restaurantId: rest.id, total: 200, dropoff: jitter() }, { 'Idempotency-Key': crypto.randomUUID() });
    const raw = JSON.stringify({ id: crypto.randomUUID(), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
    await api('/api/payments/webhook', '', raw, { 'X-Signature': `t=${t},v1=${v1}` });
    await status(o.id, rest.token, 'ACCEPTED');
    await status(o.id, rest.token, 'READY');
    restaurantOf.set(o.id, rest.id);
  }

  const started = Date.now();
  const riders = a.riders.map(rider);
  await Promise.all(Array.from({ length: ORDERS }, (_, i) => order(i).catch((e) => errors.push(e.message))));
  while (delivered < ORDERS && Date.now() - started < SPREAD + 120000) await sleep(1000);
  running = false;
  await Promise.all(riders);
  console.log({ orders: ORDERS, assigned: assigned.size, delivered, seconds: Math.round((Date.now() - started) / 1000), violations: violations.length, errors: errors.length });
  if (violations.length || errors.length) console.log(violations.slice(0, 5), errors.slice(0, 5));
  process.exit(violations.length || delivered < ORDERS ? 1 : 0);
})();
