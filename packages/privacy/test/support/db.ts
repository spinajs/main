import '@spinajs/orm-sqlite';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Connection, Model } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { PersonalDataRegistry, PersonalDataScope } from '../../src/index.js';
import { AUDIT_MODELS, AUDIT_TABLES } from '../models/audit.js';
import { ERASE_MODELS, ERASE_TABLES, REMOTE_MODELS, REMOTE_TABLES, THIRD_MODELS, THIRD_TABLES } from '../models/erase.js';
import { GRAPH_MODELS, GRAPH_TABLES } from '../models/graph.js';
import { REFUSED_TABLES } from '../models/refused.js';
import { TABLES } from '../models/shop.js';
import { KEY_MODELS, KEY_TABLES } from '../models/keys.js';
import { RETENTION_MODELS, RETENTION_REMOTE_MODELS, RETENTION_REMOTE_TABLES, RETENTION_TABLES } from '../models/retention.js';
import { TENANT_MODELS, TENANT_TABLES } from '../models/tenancy.js';
import { TestPersonalDataScope } from './scope.js';

export const CONFIG = {
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
  db: {
    DefaultConnection: 'sqlite',
    StrictTableCheck: false,
    Connections: [
      { Driver: 'orm-driver-sqlite', Name: 'sqlite', Filename: ':memory:' },
      { Driver: 'orm-driver-sqlite', Name: 'remote', Filename: ':memory:' },
    ],
  },
};

/** Applies a decorator of `@spinajs/orm` by hand: its factories return `any`, which no-unsafe-call refuses to call. */
export function applyDecorator(decorator: unknown, target: object): void {
  if (typeof decorator !== 'function') throw new TypeError('applyDecorator: not a decorator');
  Reflect.apply(decorator, undefined, [target]);
}

export interface BootOptions {
  /** Create the tables and read their info; default true. Without them the ORM knows only the declared columns. */
  readonly tables?: boolean;
  /** Models of `models/refused.ts`, `models/graph.ts`, `models/keys.ts`, `models/erase.ts`, `models/tenancy.ts`, `models/retention.ts` or `models/audit.ts` loaded in this boot only. */
  readonly extra?: ModelBaseClass | readonly ModelBaseClass[];
  /** Merged into the test configuration. */
  readonly config?: Readonly<Record<string, unknown>>;
  /** Registrations made before the ORM boots. */
  readonly register?: (container: IContainer) => void;
  /** Register TestPersonalDataScope; default true. */
  readonly scope?: boolean;
}

let app: TestApp | undefined;

/** An ORM over sqlite `:memory:` with the fixture models, and the registry resolved over it. */
export async function boot(options: BootOptions = {}): Promise<PersonalDataRegistry> {
  await shutdown();
  app = await createTestApp({
    config: { ...CONFIG, ...options.config },
    register: (container) => {
      if (options.scope !== false) container.register(TestPersonalDataScope).as(PersonalDataScope);
      options.register?.(container);
    },
  });
  // Mounted inside the app: its dispose restores the root registrations, which drops the model again.
  const tables = new Map([...REFUSED_TABLES, ...GRAPH_MODELS, ...TENANT_MODELS, ...ERASE_MODELS, ...KEY_MODELS, ...RETENTION_MODELS, ...RETENTION_REMOTE_MODELS, ...AUDIT_MODELS]);
  for (const model of [options.extra ?? []].flat()) {
    applyDecorator(Connection(THIRD_MODELS.has(model) ? 'third' : REMOTE_MODELS.has(model) || RETENTION_REMOTE_MODELS.has(model) ? 'remote' : 'sqlite'), model);
    applyDecorator(Model(tables.get(model) ?? ''), model);
  }
  const { orm } = await migrateTestDatabase(app.container);
  if (options.tables !== false) {
    const driver = orm.Connections.get('sqlite');
    if (!driver) throw new Error('boot: no sqlite connection');
    for (const [table, columns] of Object.entries({ ...TABLES, ...GRAPH_TABLES, ...ERASE_TABLES, ...RETENTION_TABLES, ...AUDIT_TABLES })) {
      await driver.schema().createTable(table, (t) => {
        t.int('Id').primaryKey().autoIncrement();
        columns(t);
      });
    }
    for (const [table, create] of Object.entries({ ...TENANT_TABLES, ...KEY_TABLES })) await driver.schema().createTable(table, create);
    // `third` exists only in a boot that configures it.
    for (const [name, tables] of [['remote', { ...REMOTE_TABLES, ...RETENTION_REMOTE_TABLES }], ['third', THIRD_TABLES]] as const) {
      const other = orm.Connections.get(name);
      for (const [table, columns] of other ? Object.entries(tables) : []) {
        await other?.schema().createTable(table, (t) => {
          t.int('Id').primaryKey().autoIncrement();
          columns(t);
        });
      }
    }
    await orm.reloadTableInfo();
  }
  return DI.resolve(PersonalDataRegistry);
}

export async function shutdown(): Promise<void> {
  await app?.dispose();
  app = undefined;
}
