import { startApp } from './app.js';

const server = await startApp();

async function shutdown(): Promise<void> {
  await server.stop();
  process.exit(0);
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
