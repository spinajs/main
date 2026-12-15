import '@spinajs/log';
import './db.js';
import './models/Todo.js';
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import { Orm } from '@spinajs/orm';

export async function startApp(): Promise<HttpServer> {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  // refuses to start while a migration is pending: run `spinajs migrate-up` first
  await DI.resolve(Orm);
  await DI.resolve(Controllers);

  const server = await DI.resolve(HttpServer);
  await server.start();
  return server;
}
