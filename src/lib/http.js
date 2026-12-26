const jwt = require('jsonwebtoken');
const { isValidObjectId } = require('mongoose');
const config = require('../config');

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
const fail = (...a) => { throw new AppError(...a); };
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const sign = (user) => jwt.sign({ sub: String(user._id), role: user.role }, config.jwtSecret, { expiresIn: '7d' });

const auth = (...roles) => (req, res, next) => {
  const header = req.headers.authorization || '';
  // EventSource cannot set headers, so the tracking stream also accepts ?token=
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.path.endsWith('/track') ? req.query.token : null;
  try {
    const p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    req.user = { id: p.sub, role: p.role };
  } catch {
    return next(new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token'));
  }
  if (roles.length && !roles.includes(req.user.role)) return next(new AppError(403, 'FORBIDDEN', 'Your role cannot do this'));
  next();
};

const validate = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) fail(400, 'VALIDATION_ERROR', 'Invalid request', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
};

const checkId = (id, what = 'Resource') => { if (!isValidObjectId(id)) fail(404, 'NOT_FOUND', `${what} not found`); return id; };

const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  let { status, code, message, details } = err;
  if (err.type === 'entity.parse.failed') [status, code, message] = [400, 'INVALID_JSON', 'Body is not valid JSON'];
  if (!status || status >= 500) {
    console.error(err);
    [status, code, message] = [500, 'INTERNAL', 'Something went wrong'];
  }
  res.status(status).json({ error: { code: code || 'BAD_REQUEST', message, details } });
};

module.exports = { AppError, fail, wrap, sign, auth, validate, checkId, errorHandler };
