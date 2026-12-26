const crypto = require('crypto');
const { z } = require('zod');
const config = require('../config');
const { PaymentEvent } = require('../models');
const { wrap, validate, checkId, fail } = require('../lib/http');
const { publish, Order } = require('../services/orders');

const TOLERANCE_S = 300;

function verify(header, raw) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(header || '');
  if (!match) fail(401, 'BAD_SIGNATURE', 'Missing or malformed X-Signature');
  const [, t, v1] = match;
  const expected = crypto.createHmac('sha256', config.webhookSecret).update(`${t}.`).update(raw).digest();
  if (!crypto.timingSafeEqual(expected, Buffer.from(v1, 'hex'))) fail(401, 'BAD_SIGNATURE', 'Signature does not match');
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_S) fail(401, 'STALE_SIGNATURE', 'Timestamp is outside the 5 minute window');
}

const schema = z.object({
  id: z.string().min(1).max(200),
  type: z.string(),
  data: z.object({ order_id: z.string(), amount: z.number() }),
});

// Mounted with express.raw so the HMAC covers the exact bytes received
module.exports = wrap(async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  verify(req.get('X-Signature'), raw);
  let json;
  try { json = JSON.parse(raw.toString()); } catch { fail(400, 'INVALID_JSON', 'Body is not valid JSON'); }
  const event = validate(schema, json);

  if (await PaymentEvent.exists({ _id: event.id })) fail(409, 'DUPLICATE_EVENT', 'Event already processed');
  if (event.type !== 'payment.succeeded') return res.json({ received: true, ignored: true });

  const order = await Order.findById(checkId(event.data.order_id, 'Order'));
  if (!order) fail(404, 'NOT_FOUND', 'Order not found');
  if (Math.abs(event.data.amount - order.total) > 0.001) fail(422, 'AMOUNT_MISMATCH', 'Amount does not match the order total');

  // Apply first (idempotent), then record, so a crash in between is safe to retry
  await Order.updateOne({ _id: order._id, paid: false }, { paid: true });
  await Order.updateOne({ _id: order._id, status: 'CANCELLED' }, { refundDue: true });
  await PaymentEvent.create({ _id: event.id, orderId: order._id })
    .catch((e) => { if (e.code === 11000) fail(409, 'DUPLICATE_EVENT', 'Event already processed'); throw e; });
  await publish(await Order.findById(order._id));
  res.json({ received: true });
});
