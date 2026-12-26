require('dotenv').config();
const env = process.env;
const num = (v, d) => (v ? Number(v) : d);

if (env.NODE_ENV === 'production' && !env.JWT_SECRET) throw new Error('JWT_SECRET is required in production');

module.exports = {
  port: num(env.PORT, 3000),
  mongoUrl: env.MONGO_URL || 'mongodb://127.0.0.1:27017/tomato',
  jwtSecret: env.JWT_SECRET || 'dev-only-secret',
  webhookSecret: env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test',
  evalEnabled: env.EVAL_ENABLED === 'true',
  adminEmail: env.ADMIN_EMAIL,
  adminPassword: env.ADMIN_PASSWORD,
  offerTimeoutMs: num(env.OFFER_TIMEOUT_MS, 30000),
  riderStaleMs: num(env.RIDER_STALE_MS, 60000),
  radiusM: num(env.DISPATCH_RADIUS_M, 5000),
  workers: num(env.DISPATCH_WORKERS, 10),
  llm: { key: env.LLM_API_KEY, baseUrl: env.LLM_BASE_URL || 'https://api.groq.com/openai/v1', model: env.LLM_MODEL },
};
