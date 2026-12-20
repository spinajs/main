import { AUTHZ_CONNECTION, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { ChangeKind } from '@spinajs/authz';
import { HistoricalTupleSource } from '@spinajs/authz-ir';
import type { PolicyIR } from '@spinajs/authz-ir';
import { AccessResource, Owner, Parent, Relation, Self, ormToIR } from '@spinajs/authz-orm';
import { Connection, Migration, Model, ModelBase, OrmMigration, Primary, Uuid } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { registerHistory } from '@spinajs/orm-history';
import { HistoryChangeReader, declareReplayState } from '@spinajs/replay-orm';

import { rowKeyState, trailReplay } from '../../src/index.js';
import type { KindLayout, ResourceColumnContributor } from '../../src/index.js';
import { TEST_CONFIG } from './db.js';

export const WINDOW = { beforeMs: 60, afterMs: 60 };

// rpc_late is written by the worker process of worker.test.ts only, which makes its model a resource after its boot.
const TABLES = ['rpc_report', 'rpc_counter', 'rpc_note', 'rpc_quiet', 'rpc_ref', 'rpc_late'] as const;

/** TEST_CONFIG with the sqlite connection on a file, which a test shares with a process of its own. */
export const fileConfig = (file: string): typeof TEST_CONFIG => ({
  ...TEST_CONFIG,
  db: { ...TEST_CONFIG.db, Connections: TEST_CONFIG.db.Connections.map((c) => (c.Name === 'sqlite' ? { ...c, Filename: file } : c)) },
});

/** Two parents, an owner, a typed relation and a `@Self` column that is not replayed. */
@Connection(AUTHZ_CONNECTION)
@Model('rpc_report')
@AccessResource('report')
export class Report extends ModelBase<Report> {
  @Primary({ generated: 'assigned' })
  public id!: string;

  @Parent('folder')
  public folder_id!: string | null;

  @Parent('space')
  public space_id!: string | null;

  @Owner()
  public owner_id!: string | null;

  @Relation('editor', { typeColumn: 'editor_type' })
  public editor_id!: string | null;

  public editor_type!: string | null;

  @Self()
  public user_id!: string | null;
}

@Connection(AUTHZ_CONNECTION)
@Model('rpc_counter')
@AccessResource('counter')
export class Counter extends ModelBase<Counter> {
  @Primary({ generated: 'assigned' })
  public id!: number;

  @Parent('folder')
  public folder_id!: number | null;
}

@Connection(AUTHZ_CONNECTION)
@Model('rpc_note')
@AccessResource('note')
export class Note extends ModelBase<Note> {
  @Primary({ generated: 'assigned' })
  public id!: string;

  @Parent('folder')
  public folder_id!: string | null;

  @Owner()
  public owner_id!: string | null;
}

// The application's own history of notes, without their owner: replay reads it on the trail 'history'.
registerHistory(Note, { exclude: ['owner_id'] });

@Connection(AUTHZ_CONNECTION)
@Model('rpc_quiet')
@AccessResource('quiet', { changelog: false })
export class Quiet extends ModelBase<Quiet> {
  @Primary({ generated: 'assigned' })
  public id!: string;

  @Parent('folder')
  public folder_id!: string | null;
}

@Connection(AUTHZ_CONNECTION)
@Model('rpc_bytes')
@AccessResource('bytes')
export class Bytes extends ModelBase<Bytes> {
  @Primary({ generated: 'assigned' })
  @Uuid()
  public id!: string;

  @Parent('folder')
  public folder_id!: string | null;
}

@Connection(AUTHZ_CONNECTION)
@Model('rpc_ref')
@AccessResource('ref')
export class Ref extends ModelBase<Ref> {
  @Primary({ generated: 'assigned' })
  public id!: string;

  @Uuid()
  @Parent('folder')
  public folder_id!: string | null;
}

/** Two classes of one type on one table: replay reads one model per table and refuses both. */
@Connection(AUTHZ_CONNECTION)
@Model('rpc_twin')
@AccessResource('twin')
export class Twin extends ModelBase<Twin> {
  @Primary({ generated: 'assigned' })
  public id!: string;

  @Parent('folder')
  public folder_id!: string | null;
}

@Connection(AUTHZ_CONNECTION)
@Model('rpc_twin')
@AccessResource('twin')
export class TwinView extends ModelBase<TwinView> {
  @Primary({ generated: 'assigned' })
  public id!: string;

  @Parent('folder')
  public folder_id!: string | null;
}

/** A resource the app tracks whose entity another model holds for replay: replay-orm refuses to declare it. */
@Connection(AUTHZ_CONNECTION)
@Model('rpc_clash')
@AccessResource('clash')
export class Clash extends ModelBase<Clash> {
  @Primary({ generated: 'assigned' })
  public id!: string;

  @Parent('folder')
  public folder_id!: string | null;
}

registerHistory(Clash);

export class ClashTwin extends ModelBase<ClashTwin> {}

declareReplayState(ClashTwin, { entity: 'rpc_clash' });

@Migration(AUTHZ_CONNECTION)
export class RpcResources_2026_11_25_03_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('rpc_report', (t) => {
      t.text('id').primaryKey();
      for (const column of ['folder_id', 'space_id', 'owner_id', 'editor_id', 'editor_type', 'user_id']) t.text(column);
    });
    await connection.schema().createTable('rpc_counter', (t) => {
      t.int('id').primaryKey();
      t.int('folder_id');
    });
    await connection.schema().createTable('rpc_note', (t) => {
      t.text('id').primaryKey();
      t.text('folder_id');
      t.text('owner_id');
    });
    await connection.schema().createTable('rpc_quiet', (t) => {
      t.text('id').primaryKey();
      t.text('folder_id');
    });
    await connection.schema().createTable('rpc_ref', (t) => {
      t.text('id').primaryKey();
      t.text('folder_id');
    });
    await connection.schema().createTable('rpc_late', (t) => {
      t.text('id').primaryKey();
      t.text('folder_id');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    for (const table of TABLES) await connection.schema().dropTable(table).ifExists();
  }
}

export const asSystem = <T>(fn: () => Promise<T>): Promise<T> => runWithPrincipal(SYSTEM, fn);

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** An instant with a pause longer than the window on each side, so every write before or after it is on a known side. */
export async function instantBetween(): Promise<Date> {
  await pause(3 * WINDOW.beforeMs);
  const at = new Date();
  await pause(3 * WINDOW.afterMs);
  return at;
}

/** A tuple source over the history of `models` at `at`, built as the authz replayer builds one. */
export async function sourceAt(contributor: ResourceColumnContributor, at: Date, models: readonly (typeof ModelBase)[], maxKeys = 1000): Promise<HistoricalTupleSource> {
  const types = Object.fromEntries(ormToIR({ classes: models }).flatMap((f) => Object.entries(f.types ?? {})));
  const ir: PolicyIR = { version: 1, types, permissions: {}, caveats: {}, combine: { default: { algorithm: 'deny-overrides' } }, principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} }, opaque: [] };
  const layouts = new Map<ChangeKind, KindLayout>([['column', contributor.layout]]);
  const view = await trailReplay(new HistoryChangeReader(), layouts).history(at, ['column'], { maxChanges: 1000, maxKeys, window: WINDOW, precisionMs: 1 });
  return new HistoricalTupleSource(ir, at, [contributor], view, rowKeyState);
}

export async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

export const failure = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );
