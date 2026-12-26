const crypto = require('crypto');
const config = require('../config');
const { Order, Rider, Job } = require('../models');
const { releaseSlot } = require('./orders');

const RETRY_MS = 3000;
const LEASE_MS = 15000;
const fresh = () => ({ online: true, lastPingAt: { $gt: new Date(Date.now() - config.riderStaleMs) } });
const hasRoom = { $expr: { $lt: [{ $size: '$held' }, '$capacity'] } };

// Atomic: the capacity check and the push are one single-document update
async function reserve(riderId, orderId) {
  const r = await Rider.updateOne(
    { _id: riderId, ...fresh(), 'held.order': { $ne: orderId }, ...hasRoom },
    { $push: { held: { order: orderId, at: new Date() } } },
  );
  return r.modifiedCount === 1;
}

// Returns when this order's job should run again, or null when it is finished
async function processOrder(orderId) {
  let order = await Order.findById(orderId).lean();
  if (!order || order.status !== 'READY' || order.riderId) return null;

  if (order.offer) {
    if (order.offer.expiresAt > new Date()) return order.offer.expiresAt;
    const cleared = await Order.findOneAndUpdate(
      { _id: orderId, riderId: null, 'offer.id': order.offer.id },
      { $set: { offer: null }, $addToSet: { tried: order.offer.riderId } },
      { returnDocument: 'after' },
    ).lean();
    if (!cleared) return new Date();
    await releaseSlot(order.offer.riderId, order._id);
    order = cleared;
  }

  const candidates = await Rider.find({
    ...fresh(), ...hasRoom,
    _id: { $nin: order.tried },
    loc: { $near: { $geometry: { type: 'Point', coordinates: [order.pickup.lng, order.pickup.lat] }, $maxDistance: config.radiusM } },
  }).limit(20).select('_id').lean();

  for (const { _id: riderId } of candidates) {
    if (!(await reserve(riderId, order._id))) continue;
    const offer = { id: crypto.randomUUID(), riderId, expiresAt: new Date(Date.now() + config.offerTimeoutMs) };
    const set = await Order.updateOne({ _id: orderId, status: 'READY', riderId: null, offer: null }, { $set: { offer } });
    if (set.modifiedCount) return offer.expiresAt;
    await releaseSlot(riderId, order._id);
    return new Date(Date.now() + RETRY_MS);
  }
  // Everyone nearby was tried or is busy: start a new round shortly
  if (order.tried.length) await Order.updateOne({ _id: orderId }, { $set: { tried: [] } });
  return new Date(Date.now() + RETRY_MS);
}

async function claim() {
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + LEASE_MS);
  return Job.findOneAndUpdate(
    { runAt: { $lte: now }, lockedUntil: { $lte: now } },
    { $set: { lockedUntil } },
    { sort: { runAt: 1 }, returnDocument: 'after' },
  ).lean();
}

async function run(job) {
  const next = await processOrder(job.orderId);
  const mine = { _id: job._id, lockedUntil: job.lockedUntil };
  if (next) await Job.updateOne(mine, { $set: { runAt: next, lockedUntil: new Date(0) } });
  else await Job.deleteOne(mine);
}

// Recovery: offline riders, orders that lost their job, slots leaked by a crash
async function sweep() {
  await Rider.updateMany({ online: true, lastPingAt: { $lte: new Date(Date.now() - config.riderStaleMs) } }, { online: false });

  const waiting = await Order.find({ status: 'READY', riderId: null }).select('_id').lean();
  if (waiting.length) {
    await Job.bulkWrite(waiting.map((o) => ({
      updateOne: { filter: { orderId: o._id }, update: { $setOnInsert: { runAt: new Date(), lockedUntil: new Date(0) } }, upsert: true },
    })), { ordered: false });
  }

  const old = new Date(Date.now() - 60000);
  for (const rider of await Rider.find({ 'held.at': { $lt: old } }).lean()) {
    for (const slot of rider.held.filter((s) => s.at < old)) {
      const used = await Order.exists({
        _id: slot.order, status: { $in: ['READY', 'PICKED_UP'] },
        $or: [{ riderId: rider._id }, { 'offer.riderId': rider._id }],
      });
      if (!used) await releaseSlot(rider._id, slot.order);
    }
  }
}

// One poller (cheap when idle) that runs up to DISPATCH_WORKERS jobs at once
function startWorkers() {
  let running = true;
  const active = new Set();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  (async () => {
    while (running) {
      try {
        if (active.size >= config.workers) { await Promise.race(active); continue; }
        const job = await claim();
        if (!job) { await sleep(500); continue; }
        const task = run(job)
          .catch((e) => console.error('dispatch', e.message))
          .finally(() => active.delete(task));
        active.add(task);
      } catch (e) {
        if (running) console.error('dispatch', e.message);
        await sleep(1000);
      }
    }
  })();
  const timer = setInterval(() => sweep().catch((e) => console.error('sweep', e.message)), 10000);
  return () => { running = false; clearInterval(timer); };
}

module.exports = { startWorkers, processOrder, sweep };
