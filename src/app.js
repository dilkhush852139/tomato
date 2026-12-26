const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const swagger = require('swagger-ui-express');
const mongoose = require('mongoose');
const config = require('./config');
const { errorHandler, AppError } = require('./lib/http');
const { support, ops, evalRouter, limiter } = require('./routes/misc');

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.post('/api/payments/webhook', express.raw({ type: '*/*', limit: '100kb' }), require('./routes/payments'));
app.use(express.json({ limit: '100kb' }));

app.get('/', (req, res) => res.json({ service: 'tomato-live', docs: '/docs', health: '/health' }));
app.get('/health', (req, res) => res.status(mongoose.connection.readyState === 1 ? 200 : 503).json({ ok: mongoose.connection.readyState === 1 }));
app.use('/docs', swagger.serve, swagger.setup(require('./docs')));
// Login is rate limited to slow password guessing
app.use('/api/auth/login', limiter);
app.use('/api/auth', require('./routes/auth').router);
app.use('/api/orders', require('./routes/orders'));
app.use('/api/riders', require('./routes/riders'));
app.use('/api/support', support);
app.use('/api/ops', ops);
if (config.evalEnabled) app.use('/api/eval', evalRouter);

app.use((req, res, next) => next(new AppError(404, 'NOT_FOUND', 'Route not found')));
app.use(errorHandler);
module.exports = app;
