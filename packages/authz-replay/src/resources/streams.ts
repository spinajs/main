import { AuthzContributor } from '@spinajs/authz';
import type { AuthzContribution, ResourceType } from '@spinajs/authz';
import { classesOf, entryOf, registeredTypes } from '@spinajs/authz-orm';
import type { ResourceEntry } from '@spinajs/authz-orm';
import { DI, Injectable, Singleton } from '@spinajs/di';
import { ModelBase, Orm, OrmMigrationGuard, QueryMethod, QueryMiddleware, extractModelDescriptor, findColumn, forQueries, writeStatementOf } from '@spinajs/orm';
import type { ModelBaseClass, QueryBuilder } from '@spinajs/orm';
import { HistoryConfigError, HistoryCoverage, historyOf, registerHistory } from '@spinajs/orm-history';
import { declareReplayState, registerReplayState } from '@spinajs/replay-orm';

import { AUTHZ_STATE_HISTORY } from '../names.js';
import { recordedColumns, relationColumns, storedAsUuidBytes } from './columns.js';
import type { RelationColumn } from './columns.js';

/** A resource model whose relation columns replay reads from row history. */
export interface ReadableResource {
  readonly readable: true;
  readonly model: ModelBaseClass;
  readonly entry: ResourceEntry;
  readonly table: string;
  /** The relation columns its history records. */
  readonly columns: readonly RelationColumn[];
  /** The relation columns the history of a model the app tracks leaves out: a read of one is a gap. */
  readonly unrecorded: readonly RelationColumn[];
  /** False: the app tracks the model on its own trail, and it is only declared for replay. */
  readonly own: boolean;
  /** False until the history of a model the app tracks was probed for the columns it leaves out. */
  readonly probed: boolean;
}

/** A resource model replay does not read: every relation read of its type is a gap naming `reason`. */
export interface RefusedResource {
  readonly readable: false;
  readonly model: unknown;
  readonly type: ResourceType;
  readonly reason: string;
}

export type PlannedResource = ReadableResource | RefusedResource;

// Registrations outlive a container, as registerHistory's own declarations do: a later boot must still tell them from the app's.
const registeredHere = new Set<ModelBaseClass>();

const isModelClass = (c: unknown): c is ModelBaseClass => typeof c === 'function' && c.prototype instanceof ModelBase;

const refused = (model: unknown, type: ResourceType, reason: string): RefusedResource => ({ readable: false, model, type, reason });

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// A migration tool's Orm (a deploy, or spinajs authz:replay, which only reads) records no coverage, and without an
// Orm nothing is recorded either.
export const applicationOrm = (): boolean => DI.get(Orm)?.Container.get(OrmMigrationGuard)?.Enabled === true;

/** Every registered `@AccessResource` class, in registration order. */
export function resourceClasses(): unknown[] {
  return [...new Set(registeredTypes().flatMap((type) => classesOf(type)))];
}

function trackedByApp(model: ModelBaseClass): boolean {
  try {
    historyOf(model);
    return true;
  } catch (e) {
    if (e instanceof HistoryConfigError) return false;
    throw e;
  }
}

function planResource(model: unknown): PlannedResource | undefined {
  if (!isModelClass(model)) return undefined;
  const d = extractModelDescriptor(model);
  const keys = d?.PrimaryKey ?? [];
  // entryOf throws for a registered model without a primary key; authz-orm refuses such a model wherever it reads it.
  if (!d || keys.length === 0) return undefined;
  const entry = entryOf(model);
  const columns = entry === undefined ? [] : relationColumns(entry);
  if (entry === undefined || columns.length === 0) return undefined;
  const { type } = entry;
  if (entry.changelog === false) return refused(model, type, `a model of ${type} keeps its relation columns out of the changelog (changelog: false)`);
  if (keys.length > 1) return refused(model, type, `${model.name} (resource '${type}') has a composite primary key (${keys.join(', ')}); row history keys a row by one column`);
  if (!d.TableName) return refused(model, type, `${model.name} (resource '${type}') has no table`);
  // Checked here: history checks the key only at the model's first write, which would then fail.
  if (storedAsUuidBytes(model, keys[0])) return refused(model, type, `the primary key ${keys[0]} of ${model.name} (resource '${type}') is stored as bytes by @Uuid(), which row history cannot key`);
  const own = registeredHere.has(model) || !trackedByApp(model);
  return { readable: true, model, entry, table: d.TableName, columns, unrecorded: [], own, probed: own };
}

// HistorySpec is internal to orm-history; its read by condition refuses a column the history excludes, masks or does not
// track, before it reads. The read itself may fail for a reason that says nothing about the column (a tenant model
// outside a scope, a table dropped since the Orm read it), and must not fail the boot.
async function recorded(model: ModelBaseClass, column: string): Promise<boolean> {
  try {
    await historyOf(model).currentWhere({ [column]: null }, 1);
    return true;
  } catch (e) {
    return !(e instanceof HistoryConfigError);
  }
}

async function completed(r: ReadableResource): Promise<ReadableResource> {
  // orm-history refuses every column of a table the Orm has not read yet (a migration tool before its migration, an
  // application booted on a missing table): left unprobed, the next settle() asks again.
  const read = extractModelDescriptor(r.model)?.Columns;
  if (!recordedColumns(r.columns).every((c) => findColumn(read, c) !== undefined)) return r;
  const probed = await Promise.all(r.columns.map(async (c) => ({ c, kept: (await recorded(r.model, c.column)) && (c.typeColumn === undefined || (await recorded(r.model, c.typeColumn))) })));
  return { ...r, columns: probed.filter((p) => p.kept).map((p) => p.c), unrecorded: probed.filter((p) => !p.kept).map((p) => p.c), probed: true };
}

function onePerTable(planned: readonly PlannedResource[]): PlannedResource[] {
  const count = new Map<string, number>();
  // Without case, as authz-orm compares tables: SQLite, MSSQL and MySQL on Windows take Docs and docs for one table.
  const key = (table: string): string => table.toLowerCase();
  for (const p of planned) if (p.readable) count.set(key(p.table), (count.get(key(p.table)) ?? 0) + 1);
  return planned.map((p) => (p.readable && (count.get(key(p.table)) ?? 0) > 1 ? refused(p.model, p.entry.type, `${p.model.name} shares the table ${p.table} with another @AccessResource model; replay reads one model per table`) : p));
}

// A refused model loses the history this package, or an earlier release of it, kept; the app's own history stays.
function ended(p: RefusedResource): RefusedResource {
  if (isModelClass(p.model) && (registeredHere.delete(p.model) || !trackedByApp(p.model))) registerHistory(p.model, false);
  return p;
}

function enrolled(p: PlannedResource): PlannedResource {
  if (!p.readable) return ended(p);
  try {
    if (p.own) {
      registerReplayState(p.model, { ...AUTHZ_STATE_HISTORY, columns: recordedColumns(p.columns) });
      registeredHere.add(p.model);
    } else {
      declareReplayState(p.model);
    }
    return p;
  } catch (e) {
    // replay-orm keeps one model per entity: its refusal is this model's, not a failed boot.
    if (p.own) registerHistory(p.model, false);
    return refused(p.model, p.entry.type, `${p.model.name} (resource '${p.entry.type}') cannot be registered for replay: ${messageOf(e)}`);
  }
}

/** The resource models of this process as replay reads them: planned when the ORM is resolved, and again for one registered later. */
@Singleton()
export class ResourceStreams {
  private planned: readonly PlannedResource[] = [];
  private readonly seen = new Set<unknown>();
  private settling: Promise<void> = Promise.resolve();

  /** Plans and registers the resource classes not seen yet; answers the models whose coverage that changes. */
  sync(): ModelBaseClass[] {
    if (!DI.get(Orm)) return [];
    const fresh = resourceClasses().filter((c) => !this.seen.has(c));
    if (fresh.length === 0) return [];
    const before = new Set<PlannedResource>(this.planned);
    // A new model on the table of a planned one refuses both, and enrolled() ends the history of the planned one.
    this.planned = onePerTable([...this.planned, ...fresh.flatMap((c) => planResource(c) ?? [])]).map((p) => (before.has(p) ? p : enrolled(p)));
    // Only once planned: a throw above rejects the Orm resolve, and a later sync must plan these classes again.
    for (const c of fresh) this.seen.add(c);
    return this.planned.flatMap((p) => (!before.has(p) && isModelClass(p.model) ? [p.model] : []));
  }

  /** Probes the history of the app's models once and records the coverage of `models`; a replay waits for it. */
  settle(models: readonly ModelBaseClass[]): Promise<void> {
    const run = async (): Promise<void> => {
      const probed = new Map(await Promise.all(this.planned.flatMap((p) => (p.readable && !p.probed ? [completed(p).then((c) => [p, c] as const)] : []))));
      this.planned = this.planned.map((p) => (p.readable ? (probed.get(p) ?? p) : p));
      if (models.length > 0) await DI.resolve(HistoryCoverage).record(models);
    };
    // A failure leaves the coverage unrecorded, which replays read as gaps.
    this.settling = this.settling.then(run).catch((e: unknown) => {
      process.emitWarning(`authz-replay: the resource models could not be probed or covered: ${messageOf(e)}`);
    });
    return this.settling;
  }

  settled(): Promise<void> {
    return this.settling;
  }

  /** Whether a sync planned, refused or passed over `model`. */
  knows(model: unknown): boolean {
    return this.seen.has(model);
  }

  /** Every planned model class: a readable one is covered from now, a refused one loses its coverage. */
  models(): ModelBaseClass[] {
    return this.planned.flatMap((p) => (isModelClass(p.model) ? [p.model] : []));
  }

  readable(): ReadableResource[] {
    return this.planned.filter((p): p is ReadableResource => p.readable);
  }

  ofModel(model: unknown): PlannedResource | undefined {
    return this.planned.find((p) => p.model === model);
  }

  ofTable(table: string): ReadableResource | undefined {
    return this.readable().find((r) => r.table === table);
  }
}

/**
 * At each domain boot: plans a model registered since the last sync, probes the app's models and, for an application's
 * Orm, records the coverage of every resource model. The registration itself runs when the ORM is resolved (the
 * listener at the end of this file).
 */
@Singleton()
@Injectable(AuthzContributor)
export class ResourceHistoryContributor extends AuthzContributor {
  async contribute(_domain: string): Promise<AuthzContribution> {
    const streams = DI.resolve(ResourceStreams);
    streams.sync();
    // A migration tool's process can still boot a domain: configuration-db-source boots the root one after 15 s.
    await streams.settle(applicationOrm() ? streams.models() : []);
    return {};
  }
}

/**
 * Plans a model made a resource after the ORM was resolved (`registerAccessResource()` in a module imported later) when
 * its first write builder is made. The capture asks its observers only when the statement runs, so the history observer
 * takes that write itself, and authz-orm's `ResourceHistoryGuard` sees it recorded.
 */
// Writes of any model: a model may become a resource after its builder resolved its middleware list.
@Injectable(QueryMiddleware, { when: forQueries({ models: () => true, methods: [QueryMethod.INSERT, QueryMethod.UPDATE, QueryMethod.DELETE] }) })
export class LateResourceRegistration extends QueryMiddleware {
  afterQueryCreation(query: QueryBuilder): void {
    const statement = writeStatementOf(query);
    const entry = statement === undefined ? undefined : entryOf(statement.model);
    if (entry === undefined) return;
    const streams = DI.resolve(ResourceStreams);
    if (streams.knows(entry.registered)) return;
    const changed = streams.sync();
    if (applicationOrm()) void streams.settle(changed);
  }
}

// Orm.resolve() has no hook of its own; the container emits this, inside the resolution, once the models are loaded
// (orm-history's coverage pass listens too). A migration tool's Orm registers as well: its migrations may write resource
// rows. A throw rejects the resolution of the Orm, so a process that cannot register does not write unrecorded.
DI.on('di.resolved.Orm', () => {
  const streams = DI.resolve(ResourceStreams);
  const changed = streams.sync();
  if (applicationOrm()) void streams.settle(changed);
});
