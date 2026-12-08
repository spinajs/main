import '@spinajs/log';
import '@spinajs/users';
import '@spinajs/authn-http';
import '@spinajs/authn-local';
import '@spinajs/authn-orm';
import '@spinajs/authn-session';
import '@spinajs/session-provider-db';
import '@spinajs/authz-http';
import '@spinajs/authz-rbac';
import './db.js';
import './models/Todo.js';
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import { Orm } from '@spinajs/orm';
import { SchedulerService } from '@spinajs/scheduler';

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
  await DI.resolve(SchedulerService);
  return server;
}
