const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { User, Rider } = require('../models');
const { wrap, sign, validate, fail } = require('../lib/http');

const location = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const register = z.object({
  role: z.enum(['customer', 'restaurant', 'rider']),
  name: z.string().min(1).max(80),
  email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(72),
  location: location.optional(),
  capacity: z.number().int().min(1).max(5).optional(),
});

router.post('/register', wrap(async (req, res) => {
  const { password, capacity, ...data } = validate(register, req.body);
  if (data.role === 'restaurant' && !data.location) fail(400, 'VALIDATION_ERROR', 'A restaurant needs a location');
  if (await User.exists({ email: data.email })) fail(409, 'EMAIL_TAKEN', 'Email already registered');
  const user = await User.create({ ...data, passwordHash: await bcrypt.hash(password, 10) })
    .catch((e) => { if (e.code === 11000) fail(409, 'EMAIL_TAKEN', 'Email already registered'); throw e; });
  if (user.role === 'rider') await Rider.create({ _id: user._id, capacity: capacity || 2 });
  res.status(201).json({ id: String(user._id), role: user.role, token: sign(user) });
}));

router.post('/login', wrap(async (req, res) => {
  const { email, password } = validate(z.object({ email: z.string().toLowerCase(), password: z.string() }), req.body);
  const user = await User.findOne({ email });
  if (!user || !(await bcrypt.compare(password, user.passwordHash || ''))) fail(401, 'BAD_CREDENTIALS', 'Wrong email or password');
  res.json({ id: String(user._id), role: user.role, token: sign(user) });
}));

module.exports = { router, location };
