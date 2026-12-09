import { createConnection } from 'node:net';

import { DI } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';

export const POSTGRES = { Host: 'localhost', Port: Number(process.env.ORM_TEST_POSTGRES_PORT ?? 15432), User: 'postgres', Password: 'postgres' };

export function postgresReachable(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: POSTGRES.Host, port: POSTGRES.Port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export async function onAdmin(statements: readonly string[]): Promise<void> {
  const admin = await DI.child().resolve<PostgresOrmDriver>(PostgresOrmDriver, [{ Name: 'tenancy-orm-pglite-pg-admin', Driver: 'orm-driver-postgres', ...POSTGRES, Database: 'postgres', Pool: { Max: 1 } }]);
  await admin.connect();
  try {
    for (const statement of statements) await admin.executeOnDb(statement, [], QueryContext.Schema);
  } finally {
    await admin.disconnect();
  }
}
