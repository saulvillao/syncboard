import { startServer } from './server.js';

const { port, close } = await startServer({
  port: Number(process.env.PORT) || 3000,
  ackDelayMs: Number(process.env.ACK_DELAY_MS) || 0,
  log: (...args) => console.log(new Date().toISOString(), ...args),
});
console.log(`SyncBoard en http://localhost:${port}`);

process.on('SIGINT', async () => { await close(); process.exit(0); });
