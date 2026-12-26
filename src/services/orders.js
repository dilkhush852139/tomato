const { Order, Rider, Job } = require('../models');
const bus = require('../lib/bus');
const { etaSeconds, toLatLng } = require('../lib/geo');

const view = (o) => ({
  id: String(o._id), status: o.status, total: o.total, paid: o.paid, refund_due: o.refundDue,
  customer_id: String(o.customerId), restaurant_id: String(o.restaurantId),
  rider_id: o.riderId ? String(o.riderId) : null,
  items: o.items, pickup: o.pickup, dropoff: o.dropoff, history: o.history, created_at: o.createdAt,
});

async function snapshot(order) {
  const rider = order.riderId ? await Rider.findById(order.riderId).lean() : null;
  const pos = toLatLng(rider);
  return { order_id: String(order._id), status: order.status, rider_location: pos, eta_seconds: etaSeconds(order, pos) };
}

const publish = async (order) => bus.emit(String(order._id), 'status', await snapshot(order));
const releaseSlot = (riderId, orderId) => Rider.updateOne({ _id: riderId }, { $pull: { held: { order: orderId } } });
const enqueueDispatch = (orderId) =>
  Job.updateOne({ orderId }, { $set: { runAt: new Date(), lockedUntil: new Date(0) } }, { upsert: true });

module.exports = { view, snapshot, publish, releaseSlot, enqueueDispatch, Order };
