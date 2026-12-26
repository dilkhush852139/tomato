const router = require('express').Router();
const { Rider, Job } = require('../models');
const { wrap, auth, validate, fail } = require('../lib/http');
const bus = require('../lib/bus');
const { etaSeconds } = require('../lib/geo');
const { publish, Order } = require('../services/orders');
const { location } = require('./auth');

const self = [auth('rider'), (req, res, next) => {
  if (req.params.id !== req.user.id) return next(Object.assign(new Error('Not your rider account'), { status: 403, code: 'FORBIDDEN' }));
  next();
}];

router.post('/:id/location', self, wrap(async (req, res) => {
  const pos = validate(location, req.body);
  // One indexed write per ping; no location history is kept
  const rider = await Rider.findOneAndUpdate(
    { _id: req.user.id },
    { $set: { loc: { type: 'Point', coordinates: [pos.lng, pos.lat] }, lastPingAt: new Date(), online: true } },
    { returnDocument: 'after' },
  ).lean();
  if (!rider) fail(404, 'NOT_FOUND', 'Rider not found');

  const watched = rider.held.map((h) => String(h.order)).filter((id) => bus.listenerCount(id));
  if (watched.length) {
    const orders = await Order.find({ _id: { $in: watched }, riderId: rider._id }).lean();
    for (const o of orders) {
      bus.emit(String(o._id), 'location', { order_id: String(o._id), status: o.status, rider_location: pos, eta_seconds: etaSeconds(o, pos) });
    }
  }
  res.json({ ok: true });
}));

router.get('/:id/offers', self, wrap(async (req, res) => {
  const orders = await Order.find({ 'offer.riderId': req.user.id, 'offer.expiresAt': { $gt: new Date() }, status: 'READY' }).lean();
  res.json({ offers: orders.map((o) => ({ offer_id: o.offer.id, order_id: String(o._id), expires_at: o.offer.expiresAt })) });
}));

router.post('/:id/offers/:offerId/accept', self, wrap(async (req, res) => {
  const { offerId } = req.params;
  // Single conditional update: exactly one caller can win, and never after expiry
  const order = await Order.findOneAndUpdate(
    { 'offer.id': offerId, 'offer.riderId': req.user.id, 'offer.expiresAt': { $gt: new Date() }, status: 'READY', riderId: null },
    { $set: { riderId: req.user.id, acceptedOfferId: offerId, offer: null } },
    { returnDocument: 'after' },
  );
  if (!order) {
    const mine = await Order.findOne({ acceptedOfferId: offerId, riderId: req.user.id });
    if (mine) return res.json({ ok: true, order_id: String(mine._id) });
    fail(409, 'OFFER_EXPIRED', 'This offer has expired or is no longer available');
  }
  await Job.deleteOne({ orderId: order._id });
  await publish(order);
  res.json({ ok: true, order_id: String(order._id) });
}));

module.exports = router;
