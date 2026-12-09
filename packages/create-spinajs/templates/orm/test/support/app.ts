import './env.js';
import '../../lib/app.js';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import type { TestApp } from '@spinajs/testing';
import { testDatabase } from './database.js';

export class TestConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      http: { port: 0 },
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      ...testDatabase,
    };
  }
}

export async function startServer(app: TestApp): Promise<string> {
  await migrateTestDatabase(app.container);
  await app.resolve(fsService);
  await app.resolve(Controllers);
  const server = await app.resolve(HttpServer);
  await server.start();
  const address = server.Server.address();
  if (address === null || typeof address === 'string') throw new Error(`the test server listens on no TCP port: ${String(address)}`);
  return `http://127.0.0.1:${address.port}`;
}
