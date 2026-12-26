const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const config = require('./config');
const app = require('./app');
const { User, initIndexes } = require('./models');
const { startWorkers } = require('./services/dispatch');

async function main() {
  await mongoose.connect(config.mongoUrl, { maxPoolSize: 50 });
  await initIndexes(); // unique and geo indexes must exist before traffic
  if (config.adminEmail && config.adminPassword) {
    await User.updateOne(
      { email: config.adminEmail.toLowerCase() },
      { $setOnInsert: { role: 'admin', name: 'Admin', passwordHash: await bcrypt.hash(config.adminPassword, 10) } },
      { upsert: true },
    );
  }
  const stop = startWorkers();
  const server = app.listen(config.port, () => console.log(`Tomato Live on :${config.port}`));
  const shutdown = () => {
    stop();
    server.close();
    server.closeAllConnections();
    mongoose.disconnect().finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => { console.error(e); process.exit(1); });
