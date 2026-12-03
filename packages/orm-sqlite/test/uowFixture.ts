/* eslint-disable prettier/prettier */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { Orm, QueryContext } from '@spinajs/orm';
import sinon from 'sinon';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db, migrations } from './common.js';

import './migrations/UowMigration_2026_07_26_00_00_00.js';
import './models/uow/UowClient.js';
import './models/uow/UowOrder.js';
import './models/uow/UowOrderItem.js';
import './models/uow/UowStrictItem.js';
import './models/uow/UowTag.js';
import './models/uow/UowOrderTag.js';
import './models/uow/UowNode.js';
import './models/uow/UowCycle.js';
import './models/uow/UowAltKey.js';
import './models/uow/UowBinKey.js';

export { UowClient } from './models/uow/UowClient.js';
export { UowOrder } from './models/uow/UowOrder.js';
export { UowOrderItem } from './models/uow/UowOrderItem.js';
export { UowStrictItem } from './models/uow/UowStrictItem.js';
export { UowTag } from './models/uow/UowTag.js';
export { UowOrderTag } from './models/uow/UowOrderTag.js';
export { UowNode } from './models/uow/UowNode.js';
export { UowCycleA, UowCycleB } from './models/uow/UowCycle.js';
export { UowAltOwner, UowAltTarget } from './models/uow/UowAltKey.js';
export { UowBinLink, UowBinOwner, UowBinTarget } from './models/uow/UowBinKey.js';

/** Registers the sqlite connection. Call once from `before()`. */
export function registerUowConnection(): void {
  DI.register(ConnectionConf).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
}

/** Boots a fresh in-memory ORM with the uow schema. Call from `beforeEach()`. */
export async function bootUow(): Promise<Orm> {
  const bootstrappers = await DI.resolve(Array.ofType(Bootstrapper));
  for (const b of bootstrappers) {
    await b.bootstrap();
  }

  const orm = await DI.resolve(Orm);
  await (await migrations()).up();
  await db().reloadTableInfo();

  return orm!;
}

/** Raw row read, bypassing the model layer — used to assert what actually reached the database. */
export async function rows<T = any>(table: string): Promise<T[]> {
  return await db().Connections.get('sqlite')!.select().from(table).asRaw<T[]>();
}

export interface ICapturedStatement {
  context: QueryContext;
  expression: string;
  bindings: any[];
}

/**
 * Records every statement the driver executes, in order, with its compiled SQL.
 *
 * Spies on `OrmDriver.execute` rather than on a dialect compiler so the assertions stay
 * valid whichever compiler subclass the driver resolves. `toDB()` is idempotent thanks to
 * the `_compiled` guard on every relation kind, so compiling here and again inside the real
 * `execute` is safe.
 */
export function captureStatements(): { statements: ICapturedStatement[]; restore: () => void } {
  const statements: ICapturedStatement[] = [];
  const driver: any = db().Connections.get('sqlite')!;
  const original = driver.execute.bind(driver);

  const stub = sinon.stub(driver, 'execute').callsFake(async (builder: any) => {
    const compiled = builder.toDB();
    const out = Array.isArray(compiled) ? compiled[0] : compiled;
    statements.push({ context: builder.QueryContext, expression: out?.expression ?? '', bindings: out?.bindings ?? [] });
    return await original(builder);
  });

  return { statements, restore: () => stub.restore() };
}
