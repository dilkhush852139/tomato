const express = require('express');
const crypto = require('crypto');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');
const { User, Rider } = require('../models');
const { wrap, auth, sign, validate, fail } = require('../lib/http');
const { ask, classifyDelay } = require('../services/support');
const { Order } = require('../services/orders');
const { location } = require('./auth');

const limiter = rateLimit({
  windowMs: 60000, limit: 30, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests, slow down' } }),
});

const support = express.Router();
support.post('/ask', limiter, auth('customer', 'admin'), wrap(async (req, res) => {
  const body = validate(z.object({ question: z.string().min(1).max(500), order_id: z.string().regex(/^[0-9a-f]{24}$/i).optional() }), req.body);
  const result = await ask(req.user, body.question, body.order_id);
  if (body.order_id && !result.facts) fail(404, 'NOT_FOUND', 'Order not found');
  res.json(result);
}));

const ops = express.Router();
ops.get('/delays', auth('admin'), wrap(async (req, res) => {
  const orders = await Order.find({ status: { $nin: ['DELIVERED', 'CANCELLED'] } }).sort({ createdAt: -1 }).limit(200).lean();
  const riders = await Rider.find({ _id: { $in: orders.map((o) => o.riderId).filter(Boolean) } }).lean();
  const byId = new Map(riders.map((r) => [String(r._id), r]));
  const list = orders.map((o) => ({ order_id: String(o._id), status: o.status, reason: classifyDelay(o, byId.get(String(o.riderId))) }));
  const summary = list.reduce((a, o) => ({ ...a, [o.reason]: (a[o.reason] || 0) + 1 }), {});
  res.json({ summary, orders: list });
}));

// Test hook for the automated evaluator. Mounted only when EVAL_ENABLED=true.
const evalRouter = express.Router();
const count = z.number().int().min(0).max(1000).default(0);
evalRouter.post('/actors', wrap(async (req, res) => {
  const body = validate(z.object({
    riders: count, restaurants: count, customers: count,
    near: location.default({ lat: 23.0225, lng: 72.5714 }),
    rider_capacity: z.number().int().min(1).max(5).default(2),
  }), req.body);
  const make = (role, n) => User.insertMany(Array.from({ length: n }, () => ({
    role, name: `${role}-${crypto.randomBytes(3).toString('hex')}`, location: body.near,
  })));
  const [riders, restaurants, customers] = await Promise.all([
    make('rider', body.riders), make('restaurant', body.restaurants), make('customer', body.customers),
  ]);
  await Rider.insertMany(riders.map((r) => ({ _id: r._id, capacity: body.rider_capacity, held: [] })));
  const out = (u) => ({ id: String(u._id), token: sign(u) });
  res.json({
    riders: riders.map((r) => ({ ...out(r), capacity: body.rider_capacity })),
    restaurants: restaurants.map(out),
    customers: customers.map(out),
  });
}));

module.exports = { support, ops, evalRouter, limiter };
