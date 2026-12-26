const rad = (d) => (d * Math.PI) / 180;

function distanceM(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// 20 km/h city speed, road distance assumed 1.3x straight line
const travelSec = (a, b) => (distanceM(a, b) * 1.3) / (20000 / 3600);
const PREP_SEC = 15 * 60;
const toLatLng = (rider) => (rider?.loc?.coordinates?.length ? { lat: rider.loc.coordinates[1], lng: rider.loc.coordinates[0] } : null);

function etaSeconds(order, riderPos, now = Date.now()) {
  if (['DELIVERED', 'CANCELLED'].includes(order.status)) return null;
  if (order.status === 'PICKED_UP') return Math.round(travelSec(riderPos || order.pickup, order.dropoff));
  const acceptedAt = order.history.find((h) => h.status === 'ACCEPTED')?.at;
  const prepLeft = order.status === 'READY' ? 0 : Math.max(60, PREP_SEC - (acceptedAt ? (now - acceptedAt) / 1000 : 0));
  const toPickup = riderPos && order.riderId ? travelSec(riderPos, order.pickup) : 5 * 60;
  return Math.round(Math.max(prepLeft, toPickup) + travelSec(order.pickup, order.dropoff));
}

module.exports = { distanceM, etaSeconds, toLatLng, PREP_SEC };
