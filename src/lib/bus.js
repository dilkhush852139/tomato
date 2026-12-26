// In-process pub/sub. Swap for Redis pub/sub to run more than one instance.
const { EventEmitter } = require('events');
const bus = new EventEmitter();
bus.setMaxListeners(0);
// bus.on(orderId, fn(event, data))
module.exports = bus;
