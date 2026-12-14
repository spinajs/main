import { DI } from '@spinajs/di';
import { startApp } from './app.js';

const server = await startApp();

async function shutdown(): Promise<void> {
  await server.stop();
  await DI.dispose();
  process.exit(0);
}

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
