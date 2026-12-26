const { Schema, model } = require('mongoose');
const oid = Schema.Types.ObjectId;
const point = { type: { type: String, enum: ['Point'] }, coordinates: { type: [Number], default: undefined } };

const userSchema = new Schema({
  role: { type: String, enum: ['customer', 'restaurant', 'rider', 'admin'], required: true },
  name: String,
  email: { type: String, unique: true, sparse: true },
  passwordHash: String,
  location: { lat: Number, lng: Number },
}, { timestamps: true });

// _id equals the rider's user id
const riderSchema = new Schema({
  _id: oid,
  capacity: { type: Number, default: 2 },
  held: [{ _id: false, order: oid, at: Date }], // one slot per pending offer or active order
  loc: point,
  lastPingAt: Date,
  online: { type: Boolean, default: false },
});
riderSchema.index({ loc: '2dsphere' });
riderSchema.index({ online: 1, lastPingAt: 1 });

const orderSchema = new Schema({
  customerId: { type: oid, required: true },
  restaurantId: { type: oid, required: true },
  riderId: { type: oid, default: null },
  items: [{ _id: false, name: String, qty: Number, price: Number }],
  total: Number,
  status: { type: String, enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'], default: 'PLACED' },
  paid: { type: Boolean, default: false },
  refundDue: { type: Boolean, default: false },
  pickup: { lat: Number, lng: Number },
  dropoff: { lat: Number, lng: Number },
  offer: { type: new Schema({ id: String, riderId: oid, expiresAt: Date }, { _id: false }), default: null },
  acceptedOfferId: String,
  tried: [oid],
  history: [{ _id: false, status: String, at: Date }],
  idemKey: { type: String, required: true },
  requestHash: String,
}, { timestamps: true });
orderSchema.index({ customerId: 1, idemKey: 1 }, { unique: true });
orderSchema.index({ 'offer.riderId': 1 });
orderSchema.index({ 'offer.id': 1 });
orderSchema.index({ status: 1, riderId: 1 });

// Durable queue: at most one dispatch job per order
const jobSchema = new Schema({ orderId: { type: oid, unique: true }, runAt: Date, lockedUntil: Date });
jobSchema.index({ runAt: 1, lockedUntil: 1 });

const eventSchema = new Schema({ _id: String, orderId: oid }, { timestamps: true });

const models = {
  User: model('User', userSchema),
  Rider: model('Rider', riderSchema),
  Order: model('Order', orderSchema),
  Job: model('Job', jobSchema),
  PaymentEvent: model('PaymentEvent', eventSchema),
};
models.initIndexes = () => Promise.all([models.User, models.Rider, models.Order, models.Job, models.PaymentEvent].map((m) => m.init()));
module.exports = models;
