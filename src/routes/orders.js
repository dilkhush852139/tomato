const router = require('express').Router();
const crypto = require('crypto');
const { z } = require('zod');
const { User } = require('../models');
const { wrap, auth, validate, checkId, fail } = require('../lib/http');
const bus = require('../lib/bus');
const { location } = require('./auth');
const { view, snapshot, publish, releaseSlot, enqueueDispatch, Order } = require('../services/orders');

const createSchema = z.object({
  restaurantId: z.string().optional(),
  restaurant_id: z.string().optional(),
  items: z.array(z.object({
    name: z.string().min(1).default('item'),
    qty: z.number().int().min(1).max(50).default(1),
    price: z.number().min(0).max(100000).default(0),
  })).max(50).default([]),
  total: z.number().positive().max(1000000).optional(),
  dropoff: location.optional(),
});

router.post('/', auth('customer'), wrap(async (req, res) => {
  const key = req.get('Idempotency-Key');
  if (!key || key.length > 200) fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (max 200 chars)');
  const body = validate(createSchema, req.body);
  const requestHash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const replay = (o) => {
    if (o.requestHash !== requestHash) fail(422, 'IDEMPOTENCY_KEY_REUSED', 'This key was used with a different body');
    return res.status(200).json(view(o));
  };
  const existing = await Order.findOne({ customerId: req.user.id, idemKey: key });
  if (existing) return replay(existing);

  const restaurantId = body.restaurantId || body.restaurant_id;
  if (!restaurantId) fail(400, 'VALIDATION_ERROR', 'restaurantId is required');
  const restaurant = await User.findOne({ _id: checkId(restaurantId, 'Restaurant'), role: 'restaurant' });
  if (!restaurant) fail(404, 'NOT_FOUND', 'Restaurant not found');
  const customer = await User.findById(req.user.id);

  const sum = body.items.reduce((s, i) => s + i.qty * i.price, 0);
  const total = Math.round((sum || body.total || 100) * 100) / 100;
  const pickup = restaurant.location;
  const dropoff = body.dropoff || (customer?.location?.lat != null ? customer.location : pickup);

  try {
    const order = await Order.create({
      customerId: req.user.id, restaurantId, items: body.items, total, pickup, dropoff,
      idemKey: key, requestHash, history: [{ status: 'PLACED', at: new Date() }],
    });
    res.status(201).json(view(order));
  } catch (e) {
    if (e.code !== 11000) throw e;
    replay(await Order.findOne({ customerId: req.user.id, idemKey: key }));
  }
}));

async function loadFor(req) {
  const order = await Order.findById(checkId(req.params.id, 'Order'));
  if (!order) fail(404, 'NOT_FOUND', 'Order not found');
  const { id, role } = req.user;
  const allowed = role === 'admin' || [order.customerId, order.restaurantId, order.riderId].some((x) => String(x) === id);
  if (!allowed) fail(403, 'FORBIDDEN', 'Not your order');
  return order;
}

router.get('/:id', auth(), wrap(async (req, res) => {
  const order = await loadFor(req);
  res.json({ ...view(order), ...(await snapshot(order)) });
}));

// target status -> allowed source states, per role
const RULES = {
  ACCEPTED: { restaurant: ['PLACED'] },
  READY: { restaurant: ['ACCEPTED'] },
  PICKED_UP: { rider: ['READY'] },
  DELIVERED: { rider: ['PICKED_UP'] },
  CANCELLED: { customer: ['PLACED'], restaurant: ['PLACED', 'ACCEPTED'], admin: ['PLACED', 'ACCEPTED', 'READY'] },
};

router.post('/:id/status', auth(), wrap(async (req, res) => {
  const { status } = validate(z.object({ status: z.enum(Object.keys(RULES)) }), req.body);
  const order = await loadFor(req);
  const from = RULES[status][req.user.role];
  if (!from) fail(403, 'FORBIDDEN', `A ${req.user.role} cannot set ${status}`);
  if (!from.includes(order.status)) fail(409, 'ILLEGAL_TRANSITION', `Cannot go from ${order.status} to ${status}`);
  if (status === 'ACCEPTED' && !order.paid) fail(409, 'PAYMENT_REQUIRED', 'Payment has not succeeded yet');

  const filter = { _id: order._id, status: order.status };
  if (req.user.role === 'rider') filter.riderId = req.user.id;
  const set = { status };
  if (status === 'CANCELLED') set.offer = null;

  const before = await Order.findOneAndUpdate(filter, { $set: set, $push: { history: { status, at: new Date() } } });
  if (!before) fail(409, 'CONFLICT', 'Order changed, fetch it and retry');

  if (status === 'READY') await enqueueDispatch(order._id);
  if (status === 'DELIVERED') await releaseSlot(before.riderId, order._id);
  if (status === 'CANCELLED') {
    const holder = before.riderId || before.offer?.riderId;
    if (holder) await releaseSlot(holder, order._id);
    await Order.updateOne({ _id: order._id, paid: true }, { refundDue: true });
  }
  const after = await Order.findById(order._id);
  await publish(after);
  res.json(view(after));
}));

router.get('/:id/track', auth(), wrap(async (req, res) => {
  const order = await loadFor(req);
  const channel = String(order._id);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  // Subscribe before reading the snapshot so no change is missed
  bus.on(channel, send);
  const beat = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => { clearInterval(beat); bus.off(channel, send); });
  send('status', await snapshot(await Order.findById(channel)));
}));

module.exports = router;
