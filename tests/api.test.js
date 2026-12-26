// Integration tests. They start the server themselves and need a running MongoDB.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { spawn } = require('child_process');
const mongoose = require('mongoose');

const PORT = 3999, BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URL = process.env.TEST_MONGO_URL || 'mongodb://127.0.0.1:27017/tomato_test';
const SECRET = 'whsec_aiopen_r2_test';
const near = { lat: 23.0225, lng: 72.5714 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server;

async function api(path, { token, body, headers = {}, raw } = {}) {
  const post = body !== undefined || raw !== undefined;
  const res = await fetch(BASE + path, {
    method: post ? 'POST' : 'GET',
    headers: { ...(post && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: raw ?? (body && JSON.stringify(body)),
  });
  return { status: res.status, body: await res.json() };
}
const signed = (event, secret = SECRET, t = Math.floor(Date.now() / 1000)) => ({
  raw: JSON.stringify(event),
  headers: { 'X-Signature': `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${JSON.stringify(event)}`).digest('hex')}` },
});
const actors = async (riders, rider_capacity = 2) =>
  (await api('/api/eval/actors', { body: { riders, restaurants: 1, customers: 1, near, rider_capacity } })).body;

async function readyOrder(a) {
  const c = a.customers[0], r = a.restaurants[0];
  const o = (await api('/api/orders', { token: c.token, headers: { 'Idempotency-Key': crypto.randomUUID() }, body: { restaurantId: r.id, total: 200 } })).body;
  await api('/api/payments/webhook', signed({ id: crypto.randomUUID(), type: 'payment.succeeded', data: { order_id: o.id, amount: 200 } }));
  await api(`/api/orders/${o.id}/status`, { token: r.token, body: { status: 'ACCEPTED' } });
  await api(`/api/orders/${o.id}/status`, { token: r.token, body: { status: 'READY' } });
  return o;
}
const offersOf = async (r) => (await api(`/api/riders/${r.id}/offers`, { token: r.token })).body.offers;
const ping = (r) => api(`/api/riders/${r.id}/location`, { token: r.token, body: near });

before(async () => {
  await mongoose.connect(MONGO_URL);
  await mongoose.connection.dropDatabase();
  server = spawn('node', ['src/server.js'], {
    env: { ...process.env, PORT, MONGO_URL, EVAL_ENABLED: 'true', OFFER_TIMEOUT_MS: '2000', LLM_API_KEY: '', WEBHOOK_SECRET: SECRET },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('server did not start');
});
after(async () => { server.kill(); await mongoose.disconnect(); });

test('parallel requests with one Idempotency-Key create one order', async () => {
  const a = await actors(0);
  const req = { token: a.customers[0].token, headers: { 'Idempotency-Key': 'same' }, body: { restaurantId: a.restaurants[0].id, total: 50 } };
  const results = await Promise.all(Array.from({ length: 10 }, () => api('/api/orders', req)));
  assert.equal(new Set(results.map((r) => r.body.id)).size, 1);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
});

test('state machine and webhook security', async () => {
  const a = await actors(0);
  const c = a.customers[0], r = a.restaurants[0];
  const o = (await api('/api/orders', { token: c.token, headers: { 'Idempotency-Key': 'k2' }, body: { restaurantId: r.id, total: 90 } })).body;
  const move = (status) => api(`/api/orders/${o.id}/status`, { token: r.token, body: { status } });
  assert.equal((await move('READY')).status, 409);
  assert.equal((await move('ACCEPTED')).body.error.code, 'PAYMENT_REQUIRED');
  const event = { id: 'evt_a', type: 'payment.succeeded', data: { order_id: o.id, amount: 90 } };
  assert.equal((await api('/api/payments/webhook', signed(event, 'wrong'))).status, 401);
  assert.equal((await api('/api/payments/webhook', signed(event, SECRET, 1000))).status, 401);
  assert.equal((await api('/api/payments/webhook', signed(event))).status, 200);
  assert.equal((await api('/api/payments/webhook', signed(event))).status, 409);
  assert.equal((await move('ACCEPTED')).status, 200);
  const help = await api('/api/support/ask', { token: c.token, body: { question: 'where is my order?' } });
  assert.equal(help.body.facts.status, 'ACCEPTED');
});

test('parallel dispatch never exceeds capacity or double assigns', async () => {
  await mongoose.connection.collection('riders').updateMany({}, { $set: { online: false } });
  const a = await actors(3);
  await Promise.all(a.riders.map(ping));
  const orders = await Promise.all(Array.from({ length: 10 }, () => readyOrder(a)));
  await sleep(1000);
  for (const r of a.riders) {
    const offers = await offersOf(r);
    assert.ok(offers.length <= 2);
    await Promise.all(offers.flatMap((o) => [0, 1].map(() => api(`/api/riders/${r.id}/offers/${o.offer_id}/accept`, { token: r.token, body: {} }))));
  }
  const final = await Promise.all(orders.map((o) => api(`/api/orders/${o.id}`, { token: a.customers[0].token })));
  const assigned = final.map((f) => f.body.rider_id).filter(Boolean);
  assert.equal(assigned.length, 6);
  for (const r of a.riders) assert.equal(assigned.filter((id) => id === r.id).length, 2);
});

test('a late accept is rejected and the offer moves to another rider', async () => {
  await mongoose.connection.collection('riders').updateMany({}, { $set: { online: false } });
  await mongoose.connection.collection('orders').updateMany({ status: 'READY', riderId: null }, { $set: { status: 'CANCELLED', offer: null } });
  const a = await actors(2);
  await Promise.all(a.riders.map(ping));
  await readyOrder(a);
  await sleep(800);
  let first, offer;
  for (const r of a.riders) { const [o] = await offersOf(r); if (o) { first = r; offer = o; } }
  assert.ok(offer, 'expected an offer');
  await sleep(2500);
  const late = await api(`/api/riders/${first.id}/offers/${offer.offer_id}/accept`, { token: first.token, body: {} });
  assert.equal(late.status, 409);
  const other = a.riders.find((r) => r.id !== first.id);
  assert.equal((await offersOf(other)).length, 1);
});
