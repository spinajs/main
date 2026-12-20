import { DI, Injectable } from '@spinajs/di';
import { DbClock } from '@spinajs/durable';
import { ConcurrencyConflict, InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import { checkTenantSettings, isTenantId, sweepTenantPart, tenantChanged, tenantRef, tenantRegistry } from '@spinajs/tenancy';
import { Orm } from '@spinajs/orm';
import type { MigrationResolveAction, OrmDriver } from '@spinajs/orm';
import type { TenantDataPartContext, TenantExportTarget, TenantPlacement, TenantRecord } from '@spinajs/tenancy';
import { DateTime } from 'luxon';
import { isDeepStrictEqual } from 'node:util';

import { TENANT_MODEL } from '../models/TenantModel.js';
import type { TenantModel } from '../models/TenantModel.js';
import { storableSettings } from '../settings.js';
import { canTransition } from '../state-machine.js';
import { TenantStateService } from '../states.js';
import { announce, inTenant, messageOf, reasonOf, refuseTenantScope } from './announce.js';
import { TenantLifecycle, TenantSeeder, TenantStateConflict } from './contracts.js';
import type { ExportReport, MigrationReport, TenantProvisionInput } from './contracts.js';
import { assertDomainsFree, normalizeDomains } from './domains.js';
import { LIFECYCLE_LEASE_MS, claimLifecycle } from './lease.js';
import type { LifecycleLease } from './lease.js';
import { assertSchemaFree, migrateTenantSchema, placedBaseDrivers, releaseTenantConnections, resolveTenantMigration, tenantSchemaOf } from './placement.js';
import { checkTenantSchema } from './schema-checks.js';
import { TenantProvisioner, newSchemaToken, schemaMarkText } from './provisioner.js';
import type { TenantSchemaMark } from './provisioner.js';
import { assertBridges, checkLeftBridges, lifecycleBridges, withBridges } from './bridges.js';
import { TenantDeletionStopped, deleteTenantRows, lifecycleDrainMs, onSharedConnection, scrubDeletedTenant } from './delete.js';
import { recordLifecycleEvent } from './events.js';
import { installationBridges } from './known-bridges.js';
import { exportTargetOf, exportTenantData, pageTenantRows, tenantDataParts } from './export.js';
import { iso, refuseOvertakenActivation, requireRow, writeLifecycle } from './record.js';
import type { LifecycleOperation, LifecycleOperationKind, TenantLifecycleState, TenantSuspension } from './state.js';
import { withSystemScope } from './system.js';
import { tenantDataPlan } from './walker.js';
import type { TenantDataPlan } from './walker.js';

const NAME_MAX = 128;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** What `provision()` writes, checked and normalized. */
export interface ProvisionPlan {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly domains: readonly string[];
  readonly settings: Record<string, unknown>;
  readonly placement: TenantPlacement | undefined;
}

/** The steps of one operation: a step that finished is skipped when the operation runs again. */
export interface LifecycleSteps {
  step(name: string, fn: () => Promise<void>): Promise<void>;
  /** Writes `patch` into the lifecycle record while the operation holds the tenant. */
  record(patch: Partial<TenantLifecycleState>): Promise<void>;
}

async function tenantSeeders(): Promise<TenantSeeder[]> {
  if (!DI.RootContainer.hasRegistered(TenantSeeder)) return [];
  const resolved: unknown = await DI.resolve(Array.ofType(TenantSeeder));
  const seeders = Array.isArray(resolved) ? resolved.filter((s): s is TenantSeeder => s instanceof TenantSeeder) : [];
  const names = new Set<string>();
  for (const seeder of seeders) {
    if (names.has(seeder.name)) throw new InvalidOperation(`tenancy-orm: two tenant seeders are named "${seeder.name}"`);
    names.add(seeder.name);
  }
  return seeders.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

function assertMigratable(row: TenantModel): void {
  if (row.state === 'active' || row.state === 'suspended') return;
  throw new TenantStateConflict(`tenancy-orm: tenant "${row.id}" is ${row.state}; ${row.state === 'provisioning' ? 'provision() migrates it' : 'a tenant on its way out is not migrated'}`);
}

function assertExportable(row: TenantModel): void {
  if (row.state === 'active' || row.state === 'suspended') return;
  throw new TenantStateConflict(`tenancy-orm: tenant "${row.id}" is ${row.state}; only an active or suspended tenant is exported`);
}

/** A deletion needs a tenant that no longer serves: suspended, deleting, or a provisioning that never served (P6). */
function assertDeletable(row: TenantModel): void {
  if (row.state === 'active') throw new TenantStateConflict(`tenancy-orm: tenant "${row.id}" is active; suspend it first, a deletion cannot be undone`);
}

const foreignOwner = (mark: TenantSchemaMark, id: string): string => `${mark.tenant === id ? 'another row of this tenant id' : `tenant "${mark.tenant}"`}${mark.deleted ? ' (a tombstone)' : ''}`;

const inParentheses = (hint: string | undefined): string => (hint === undefined ? '' : ` (${hint})`);

function sameInput(row: TenantModel, plan: ProvisionPlan): boolean {
  const stored = row.toRecord();
  return (
    row.slug === plan.slug &&
    row.name === plan.name &&
    (row.placement?.schema ?? null) === (plan.placement?.schema ?? null) &&
    isDeepStrictEqual([...stored.domains].sort(), [...plan.domains].sort()) &&
    isDeepStrictEqual(stored.settings, plan.settings)
  );
}

/**
 * The operation's first record write. A move to active takes no lease and may commit after admit's read, so a deletion's
 * first write also needs the state that admit read; when it wrote nothing, admit on the row as it is now names why.
 */
async function firstWrite(write: (fence: Readonly<Record<string, unknown>>) => Promise<void>, kind: LifecycleOperationKind, lease: LifecycleLease, row: TenantModel, admit?: (row: TenantModel) => void | Promise<void>): Promise<void> {
  if (kind !== 'delete') return write(lease.fence);
  try {
    await write({ ...lease.fence, state: row.state });
  } catch (err) {
    if (!(err instanceof ConcurrencyConflict)) throw err;
    const current = await requireRow(row.id);
    await admit?.(current);
    if (current.state !== row.state) throw new ConcurrencyConflict(`tenancy-orm: tenant "${row.id}" moved from ${row.state} to ${current.state} while its deletion started; run the deletion again`);
    throw err;
  }
}

@Injectable(TenantLifecycle)
export class DefaultTenantLifecycle extends TenantLifecycle {
  public async provision(input: TenantProvisionInput): Promise<TenantRecord> {
    refuseTenantScope('provision');
    const plan = await this.planProvision(input);
    await checkTenantSettings(plan.settings);
    const seeders = await tenantSeeders();
    const row = await DI.resolve(TENANT_MODEL).where('id', plan.id).first();
    if (row) this.assertResumable(row, plan);
    else await this.insertProvisioning(plan);

    const body = async (steps: LifecycleSteps): Promise<TenantRecord> => {
      if (plan.placement !== undefined) await this.place(plan.id, plan.placement.schema, steps);
      await this.seed(plan.id, steps, seeders);
      await this.activate(plan.id, steps);
      return (await requireRow(plan.id)).toRecord();
    };
    const provisioned = await this.operate(plan.id, 'provision', undefined, body, (current) => this.assertResumable(current, plan));
    await recordLifecycleEvent({ action: 'tenant.provision', tenant: plan.id, outcome: 'ok', data: { placement: provisioned.placement?.schema ?? null } });
    return provisioned;
  }

  public async suspend(id: string, reason: string): Promise<void> {
    refuseTenantScope('suspend');
    const why = reasonOf(reason, 'suspend');
    await DI.resolve(DbClock).sync();
    await this.moveSuspension(id, 'suspended', { reason: why, at: iso(this.now()) });
    await releaseTenantConnections(await DI.resolve(Orm), id);
    await recordLifecycleEvent({ action: 'tenant.suspend', tenant: id, outcome: 'ok', reason: why });
  }

  public async resume(id: string): Promise<void> {
    refuseTenantScope('resume');
    await this.moveSuspension(id, 'active', null);
    await recordLifecycleEvent({ action: 'tenant.resume', tenant: id, outcome: 'ok' });
  }

  public async migrate(id: string): Promise<MigrationReport> {
    refuseTenantScope('migrate');
    const row = await requireRow(id);
    assertMigratable(row);
    const placement = row.toRecord().placement;
    if (placement === undefined) return { tenant: row.id, status: 'skipped', executed: [] };

    return this.leased(id, async (lease) => {
      // A deletion may have claimed and released the tenant between the read above and the claim.
      const held = await requireRow(id);
      assertMigratable(held);
      await this.assertOwnSchema(id, placement.schema, held.lifecycleRecord(), lease);
      const { executed, applied } = await migrateTenantSchema(await DI.resolve(Orm), placement.schema, id);
      const state = (await requireRow(id)).lifecycleRecord();
      await writeLifecycle(id, { ...withBridges(state, await lifecycleBridges()), migrated: applied }, lease.fence);
      return { tenant: row.id, status: executed.length > 0 ? 'migrated' : 'current', schema: placement.schema, executed };
    });
  }

  /** Records the outcome of a FAILED migration in tenant `id`'s schema, as `migrate-resolve` does for a shared one. */
  public async resolveMigration(id: string, name: string, action: MigrationResolveAction): Promise<void> {
    refuseTenantScope('resolving a migration');
    const row = await requireRow(id);
    // A provisioning tenant too: a migration that FAILED in its `migrate` step blocks every retry of provision().
    if (row.state === 'deleting' || row.state === 'deleted') throw new TenantStateConflict(`tenancy-orm: tenant "${id}" is ${row.state}; a tenant on its way out is not migrated`);
    const placement = row.toRecord().placement;
    if (placement === undefined) throw new InvalidOperation(`tenancy-orm: tenant "${id}" has no schema of its own; resolve its migrations with migrate-resolve`);
    await this.leased(id, async () => resolveTenantMigration(await DI.resolve(Orm), placement.schema, name, action));
  }

  public async export(id: string, target: { fs: string; path: string }): Promise<ExportReport> {
    refuseTenantScope('export');
    const where = exportTargetOf(target);
    const row = await requireRow(id);
    assertExportable(row);
    const bridges = await installationBridges(id, 'export');
    assertBridges(id, 'export', row.lifecycleRecord(), bridges.here, bridges.known);
    const plan = tenantDataPlan(await DI.resolve(Orm));

    return this.leased(id, async (lease) => {
      // A deletion may have claimed and released the tenant since the read above.
      const held = await requireRow(id);
      assertExportable(held);
      const record = held.toRecord();
      const now = () => this.now();
      const beat = () => lease.renew();
      const report = await withSystemScope(() => inTenant(id, () => exportTenantData(plan, record, where, now, beat)));
      const state = (await requireRow(id)).lifecycleRecord();
      await writeLifecycle(id, { ...withBridges(state, await lifecycleBridges()), exports: [...(state.exports ?? []), { fs: where.fs, path: where.path, at: report.at }] }, lease.fence);
      await recordLifecycleEvent({ action: 'tenant.export', tenant: id, outcome: 'ok', data: { fs: where.fs, path: where.path, models: report.models.length } });
      return report;
    });
  }

  public async delete(id: string, options: { reason: string; keepExport?: boolean; leaveBridges?: readonly string[] }): Promise<void> {
    refuseTenantScope('delete');
    const reason = reasonOf(options.reason, 'delete');
    const row = await requireRow(id);
    if (row.state === 'deleted') return;
    assertDeletable(row);
    const { here, known } = await installationBridges(id, 'delete');
    const leave = checkLeftBridges(id, row.lifecycleRecord(), here, known, options.leaveBridges ?? []);
    assertBridges(id, 'delete', row.lifecycleRecord(), here, known, leave);
    const plan = tenantDataPlan(await DI.resolve(Orm));
    if (plan.cycle.length > 0) throw new InvalidOperation(`tenancy-orm: tenant "${id}" cannot be deleted: the tenant models ${plan.cycle.join(', ')} reference each other in a circle, so no order deletes their rows`);

    const record = row.toRecord();
    const keepExport = options.keepExport === true;
    const data = { keepExport, notes: plan.notes, ...(leave.length > 0 ? { left: leave } : {}) };
    await recordLifecycleEvent({ action: 'tenant.delete', tenant: id, outcome: 'attempt', reason, data });
    try {
      // The state and the bridges again under the lease, before the delete record is written: a resume, or an export
      // that recorded a bridge, between the read above and the claim must not leave a started deletion on the row.
      const admit = async (current: TenantModel): Promise<void> => {
        assertDeletable(current);
        const again = await installationBridges(id, 'delete');
        assertBridges(id, 'delete', current.lifecycleRecord(), again.here, again.known, leave);
      };
      await this.operate(id, 'delete', reason, (steps) => this.deleteSteps(id, record, plan, keepExport, steps), admit);
    } catch (err) {
      const stopped = err instanceof TenantDeletionStopped ? { stopped: { step: err.step, objects: err.objects } } : {};
      await recordLifecycleEvent({ action: 'tenant.delete', tenant: id, outcome: 'failed', reason, data: { ...data, error: messageOf(err), ...stopped } }).catch(() => undefined);
      throw err;
    }
    await recordLifecycleEvent({ action: 'tenant.delete', tenant: id, outcome: 'ok', reason, data });
  }

  /** Database time in milliseconds since the epoch, so the lease does not depend on this machine's clock; a test moves it to let a lease expire. */
  protected now(): number {
    return DI.resolve(DbClock).now();
  }

  protected states(): Promise<TenantStateService> {
    return Promise.resolve(DI.resolve(TenantStateService));
  }

  protected async planProvision(input: TenantProvisionInput): Promise<ProvisionPlan> {
    const id = tenantRef(input.id).id;
    if (!isTenantId(input.slug)) throw new InvalidArgument('tenancy-orm: a slug is 1 to 64 characters of a-z, 0-9, "_" and "-"', 'slug');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (name === '' || name.length > NAME_MAX) throw new InvalidArgument(`tenancy-orm: a tenant name is 1 to ${NAME_MAX} characters`, 'name');
    const bases = placedBaseDrivers(await DI.resolve(Orm));
    const placement: TenantPlacement | undefined = input.placement ?? (bases.length > 0 ? { kind: 'schema', schema: tenantSchemaOf(id) } : undefined);
    if (placement !== undefined) {
      if (bases.length === 0) throw new InvalidArgument('tenancy-orm: the application has no schema-mode model, so a tenant schema would hold nothing', 'placement');
      if (placement.kind !== 'schema') throw new InvalidArgument('tenancy-orm: a placement is { kind: "schema", schema }', 'placement');
      checkTenantSchema(placement.schema, bases);
    }
    if (input.settings !== undefined && !isRecord(input.settings)) throw new InvalidArgument('tenancy-orm: the settings of a tenant are an object', 'settings');
    return { id, slug: input.slug, name, domains: normalizeDomains(input.domains ?? []), settings: storableSettings(id, input.settings ?? {}), placement };
  }

  /** A retry repairs a provisioning that did not finish; it does not edit it. */
  protected assertResumable(row: TenantModel, plan: ProvisionPlan): void {
    const unfinished = row.lifecycleRecord().operation?.kind === 'provision';
    if (row.state === 'active' && !unfinished) throw new ResourceDuplicated(`tenancy-orm: tenant "${row.id}" exists and is active`);
    if (row.state !== 'provisioning' && !(row.state === 'active' && unfinished)) {
      throw new TenantStateConflict(`tenancy-orm: tenant "${row.id}" is ${row.state}; only a provisioning that did not finish is provisioned again`);
    }
    if (!sameInput(row, plan)) throw new InvalidArgument(`tenancy-orm: tenant "${row.id}" is being provisioned with another slug, name, placement, domains or settings; retry with the input of the first call`, 'input');
  }

  protected async insertProvisioning(plan: ProvisionPlan): Promise<void> {
    if (await DI.resolve(TENANT_MODEL).where('slug', plan.slug).first()) throw new ResourceDuplicated(`tenancy-orm: the slug "${plan.slug}" belongs to another tenant`);
    await assertDomainsFree(plan.id, plan.domains);
    if (plan.placement !== undefined) {
      await assertSchemaFree(plan.id, plan.placement.schema);
      // A new tenant never takes over a schema that exists, marked for someone or not.
      const provisioner = await DI.resolve(TenantProvisioner);
      for (const base of placedBaseDrivers(await DI.resolve(Orm))) {
        if ((await provisioner.owner(base, plan.placement.schema)) !== undefined) {
          throw new ResourceDuplicated(`tenancy-orm: the schema "${plan.placement.schema}" exists on connection ${base.Options.Name}; a new tenant gets a schema of its own`);
        }
      }
    }
    const now = DateTime.utc();
    const lifecycle: TenantLifecycleState = { operation: { kind: 'provision', done: ['record'], startedAt: iso(this.now()) } };
    const Tenants = DI.resolve(TENANT_MODEL);
    await new Tenants({ id: plan.id, slug: plan.slug, name: plan.name, state: 'provisioning', domains: [...plan.domains], placement: plan.placement ?? null, settings: plan.settings, lifecycle, created_at: now, updated_at: now }).insert();
    // A lookup of the id before this insert left a remembered miss in the registry cache. Dropped here at once: inside a
    // caller transaction the announcement waits for the commit, and the seed step reads the tenant before it.
    (await tenantRegistry()).invalidate(plan.id);
    await announce(plan.id);
  }

  /** The tenant's schema and its tables, before the seeders and before `activate`. */
  protected async place(id: string, schema: string, steps: LifecycleSteps): Promise<void> {
    const orm = await DI.resolve(Orm);
    const provisioner = await DI.resolve(TenantProvisioner);
    await steps.step('placement', async () => {
      // Again, now that this row is written: of two provisionings that chose one schema at once, at least one sees
      // the other's row here; `create` itself refuses a schema not marked for this row.
      await assertSchemaFree(id, schema);
      // The token is on the row before the schema exists, so a crash after the CREATE finds its own mark.
      let token = (await requireRow(id)).lifecycleRecord().schemaToken;
      if (token === undefined) {
        token = newSchemaToken();
        await steps.record({ schemaToken: token });
      }
      for (const base of placedBaseDrivers(orm)) await provisioner.create(base, schema, id, token);
    });
    await steps.step('migrate', async () => {
      const { applied } = await migrateTenantSchema(orm, schema, id);
      await steps.record({ migrated: applied });
    });
  }

  /** TL-7: deleting, every data part, the schema, the rows children first, the drain, the final pass, deleted. */
  protected async deleteSteps(id: string, record: TenantRecord, plan: TenantDataPlan, keepExport: boolean, steps: LifecycleSteps): Promise<void> {
    const orm = await DI.resolve(Orm);
    // Read again under the lease: an export that ended between delete()'s first read and the claim is kept.
    const held = (await requireRow(id)).lifecycleRecord();
    const keep: TenantExportTarget[] = keepExport ? (held.exports ?? []).map((e) => ({ fs: e.fs, path: e.path })) : [];
    await steps.step('deleting', async () => {
      if ((await requireRow(id)).state !== 'deleting') await (await this.states()).transition(id, 'deleting');
      await releaseTenantConnections(orm, id);
    });
    // `record` was read before the step above; a part is told the state the tenant has now.
    const context: TenantDataPartContext = { tenant: { ...record, state: 'deleting' }, keep };
    const inScope = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope(() => inTenant(id, () => onSharedConnection(fn)));
    const parts = await tenantDataParts();
    for (const part of parts) {
      await steps.step(`part:${part.name}`, () => inScope(() => part.purge(context)));
    }
    const placement = record.placement;
    if (placement !== undefined) await steps.step('schema', () => this.dropSchema(id, placement.schema, steps));
    for (const model of plan.deleteOrder) {
      await steps.step(`rows:${model.name}`, async () => {
        await inScope(() => deleteTenantRows(model, id));
      });
    }
    // The final pass runs once nothing admitted before the tenant was closed can still write.
    await steps.step('drain', () => this.awaitDrain(id));
    // A part may forget what it keeps of a row by reading the row (authz's grants at its key): a row written after the
    // part's step is read by the part before the final pass deletes it.
    const purgeParts = async (): Promise<void> => {
      for (const part of parts) await inScope(() => part.purge(context));
    };
    // A request or job admitted before the suspension may have written a row after its model's step. Delete again in
    // the same order, then count; rows that keep coming stop the deletion.
    await steps.step('rows:verify', async () => {
      await purgeParts();
      await this.verifyRows(id, plan, inScope);
    });
    // The same for what the parts keep (the outbox, sessions, idempotency, scheduler rows).
    await steps.step('parts:verify', async () => {
      // rows:verify is done once this step stopped; what kept a part busy may have written rows until the rerun.
      await purgeParts();
      await this.verifyRows(id, plan, inScope);
      const busy: string[] = [];
      for (const part of parts) {
        const left = await inScope(() => sweepTenantPart(part, context));
        if (left > 0) busy.push(`${part.name} (${left})`);
      }
      if (busy.length > 0) {
        throw new TenantDeletionStopped(id, 'parts:verify', busy, `${busy.join(', ')} still received data of the tenant after three sweeps; something admitted before the suspension still writes; run the deletion again when it ended`);
      }
    });
    await steps.step('deleted', async () => {
      await scrubDeletedTenant(id);
      if ((await requireRow(id)).state !== 'deleted') await (await this.states()).transition(id, 'deleted');
    });
  }

  /** Step `drain`: `tenancy.lifecycle.drainMs` has passed since the tenant stopped admitting work (its suspension). */
  protected async awaitDrain(id: string): Promise<void> {
    const row = await requireRow(id);
    const closedAt = [row.suspensionRecord()?.at, row.lifecycleRecord().operation?.startedAt].map((at) => Date.parse(at ?? '')).find(Number.isFinite);
    const closed = closedAt ?? this.now();
    const drainMs = this.drainMs();
    if (this.now() >= closed + drainMs) return;
    throw new TenantDeletionStopped(
      id,
      'drain',
      [],
      `the final pass runs only once every request, job and command admitted before the tenant was closed (${iso(closed)}) had tenancy.lifecycle.drainMs (${drainMs} ms) to end; its data is removed, and the tenant stays deleting and refused until the deletion runs again, which nothing does on its own: run the deletion again after ${iso(closed + drainMs)}`,
    );
  }

  /** A test sets its own. */
  protected drainMs(): number {
    return lifecycleDrainMs();
  }

  protected async verifyRows(id: string, plan: TenantDataPlan, inScope: <T>(fn: () => Promise<T>) => Promise<T>): Promise<void> {
    const left: string[] = [];
    for (const model of plan.deleteOrder) await inScope(() => deleteTenantRows(model, id));
    for (const model of plan.deleteOrder) {
      const rows = await inScope(() => pageTenantRows(model, () => Promise.resolve()));
      if (rows > 0) left.push(`${model.name} (${rows})`);
    }
    if (left.length > 0) {
      throw new TenantDeletionStopped(id, 'rows:verify', left, `rows of the tenant were written while it was deleted and are still there: ${left.join(', ')}; something admitted before the suspension still writes; run the deletion again when it ended`);
    }
  }

  /** Step `schema`: on every placed connection, a schema with this row's mark only, never with what depends on it from outside. */
  protected async dropSchema(id: string, schema: string, steps: LifecycleSteps): Promise<void> {
    const orm = await DI.resolve(Orm);
    const provisioner = await DI.resolve(TenantProvisioner);
    const bases = placedBaseDrivers(orm);
    // With no schema-mode model in this process the loop would drop nothing and the step would be written down as
    // done, the schema and its data left behind.
    if (bases.length === 0) throw new InvalidOperation(`tenancy-orm: tenant "${id}" has the schema "${schema}", and this process has no schema-mode model on a configured connection to drop it from; run the deletion where the application's models are loaded`);
    // Other processes let go of theirs when they hear of `deleting`; this one releases its own once more before the drop.
    await releaseTenantConnections(orm, id);
    // A row without a token (written past provision()) gets one, so a drop compares a whole mark.
    let token = (await requireRow(id)).lifecycleRecord().schemaToken;
    if (token === undefined) {
      token = newSchemaToken();
      await steps.record({ schemaToken: token });
    }
    const blocked: string[] = [];
    const busy: { connection: string; hint?: string }[] = [];
    const foreign: string[] = [];
    let firstForeign: OrmDriver | undefined;
    const unmarked: { connection: string; holds: string; mark: string }[] = [];
    for (const base of bases) {
      const result = await provisioner.drop(base, schema, id, token);
      if (result.status === 'blocked') blocked.push(...result.dependents.map((object) => `${base.Options.Name}: ${object}`));
      if (result.status === 'busy') busy.push({ connection: base.Options.Name, hint: result.hint });
      if (result.status === 'foreign') {
        firstForeign ??= base;
        foreign.push(`${base.Options.Name}: ${foreignOwner(result.mark, id)}`);
      }
      if (result.status === 'unmarked') {
        const holds = result.relations.length > 0 ? result.relations.join(', ') : 'no table';
        unmarked.push({ connection: base.Options.Name, holds, mark: base.schema().schemaCommentStatement(schema, schemaMarkText(id, token)) });
      }
    }
    if (blocked.length > 0) {
      throw new TenantDeletionStopped(id, 'schema', blocked, `objects outside its schema depend on it, and dropping the schema would drop them too: ${blocked.join('; ')}; remove them, or change them so they no longer use the schema "${schema}", then run the deletion again`);
    }
    // The drop's lock timed out; the schema and its data are as they were.
    if (busy.length > 0) {
      const names = busy.map((b) => b.connection);
      throw new TenantDeletionStopped(id, 'schema', names, `a unit of work still holds a table of the schema "${schema}" on ${names.join(', ')}, so the drop did not get its lock in time and dropped nothing; the tenant stays deleting and refused; run the deletion again once that work ended${inParentheses(busy[0].hint)}`);
    }
    // The schema stays, so the deletion does not end as if it had gone.
    if (firstForeign !== undefined) {
      throw new TenantDeletionStopped(
        id,
        'schema',
        foreign,
        `the schema "${schema}" carries the mark of ${foreign.join(', ')}, so it is not dropped. If it is this tenant's (its row was rewritten or restored without its token), mark it for this row: ${firstForeign.schema().schemaCommentStatement(schema, schemaMarkText(id, token))}; if it belongs to another installation or another tenant, this row names the wrong schema: UPDATE tenants SET placement = NULL WHERE id = '${id}'; then run the deletion again`,
      );
    }
    if (unmarked.length > 0) {
      throw new TenantDeletionStopped(
        id,
        'schema',
        unmarked.map((u) => u.connection),
        `the schema "${schema}" carries no tenant mark, so it is not dropped; ${unmarked.map((u) => `on ${u.connection} it holds ${u.holds}, which a drop removes`).join('; ')}. If it is tenant "${id}"'s (created by hand or before the lifecycle), mark it: ${unmarked.map((u) => u.mark).join('; ')}; then run the deletion again`,
      );
    }
  }

  /**
   * The schema carries this row's mark on every placed connection. A row without a token (a schema made by hand)
   * gets one written here, and the call stops with the statement that marks the schema: a human decides it is the tenant's.
   */
  protected async assertOwnSchema(id: string, schema: string, state: TenantLifecycleState, lease: LifecycleLease): Promise<void> {
    const provisioner = await DI.resolve(TenantProvisioner);
    let token = state.schemaToken;
    if (token === undefined) {
      token = newSchemaToken();
      await writeLifecycle(id, { ...state, schemaToken: token }, lease.fence);
    }
    for (const base of placedBaseDrivers(await DI.resolve(Orm))) {
      const mark = await provisioner.owner(base, schema);
      if (mark && !mark.deleted && mark.tenant === id && mark.token === token) continue;
      throw new InvalidOperation(
        `tenancy-orm: the schema "${schema}" is not marked for this row of tenant "${id}" on connection ${base.Options.Name}${mark === null ? `; if it is this tenant's, mark it: ${base.schema().schemaCommentStatement(schema, schemaMarkText(id, token))}` : ''}; nothing was migrated`,
      );
    }
  }

  protected async seed(id: string, steps: LifecycleSteps, seeders: readonly TenantSeeder[]): Promise<void> {
    for (const seeder of seeders) {
      await steps.step(`seed:${seeder.name}`, async () => {
        const record = (await requireRow(id)).toRecord();
        try {
          await inTenant(id, () => seeder.seed(record));
        } catch (err) {
          throw new InvalidOperation(`tenancy-orm: the tenant seeder "${seeder.name}" failed for tenant "${id}": ${messageOf(err)}`, err);
        }
      });
    }
  }

  protected async activate(id: string, steps: LifecycleSteps): Promise<void> {
    await steps.step('activate', async () => {
      if ((await requireRow(id)).state !== 'active') await (await this.states()).transition(id, 'active');
    });
  }

  /**
   * One compare-and-set of the state that carries the suspension record. It takes no lease, so it never waits for a
   * running operation and never writes the lifecycle record that operation holds. The row reads only choose the
   * refusal and the statement's condition decides; once replicas serve reads, they must still read the primary.
   */
  protected async moveSuspension(id: string, to: 'active' | 'suspended', suspension: TenantSuspension | null): Promise<void> {
    const row = await requireRow(id);
    await this.admitSuspension(row, to);
    if (!(await row.writeSuspension(to, suspension))) {
      const current = await requireRow(id);
      if (to === 'active') await refuseOvertakenActivation(current, 'suspended');
      await this.admitSuspension(current, to);
      throw new ConcurrencyConflict(`tenancy-orm: tenant "${id}" changed while it was moved to ${to}; try again`);
    }
    await announce(id);
  }

  protected async admitSuspension(row: TenantModel, to: 'active' | 'suspended'): Promise<void> {
    if (to === 'suspended') {
      if (row.state === 'suspended') {
        // A suspension whose process died before it announced the change is announced by the call that repeats it. Not
        // after a commit: nothing is written, and the refusal below would roll a caller transaction back with it.
        await tenantChanged(row.id);
        throw new TenantStateConflict(`tenancy-orm: tenant "${row.id}" is already suspended`);
      }
      if (!canTransition(row.state, to)) throw new TenantStateConflict(`tenancy-orm: tenant "${row.id}" cannot go from ${row.state} to suspended`);
      return;
    }
    if (row.state !== 'suspended') throw new TenantStateConflict(`tenancy-orm: tenant "${row.id}" is ${row.state}; only a suspended tenant resumes`);
    row.assertDeletionNotStarted();
  }

  protected async leased<T>(id: string, fn: (lease: LifecycleLease) => Promise<T>): Promise<T> {
    await DI.resolve(DbClock).sync();
    const lease = await claimLifecycle(id, () => this.now());
    // One step (a seeder, a large table) may outlast the lease; a renewal that fails is met by the next fenced write.
    const beat = setInterval(() => void lease.renew().catch(() => undefined), LIFECYCLE_LEASE_MS / 3);
    beat.unref();
    try {
      return await fn(lease);
    } finally {
      clearInterval(beat);
      // The operation's own outcome is the one to report; a lease left behind expires by itself.
      await lease.release().catch(() => undefined);
    }
  }

  /**
   * Runs `body` as operation `kind` of tenant `id`, holding its lease: the steps it finishes are written down, a
   * step that throws is written down as failed, and the record of the operation goes when `body` returns. `admit`
   * checks the row again once the lease is held: what was read before may have changed until then.
   */
  protected operate<T>(id: string, kind: LifecycleOperationKind, reason: string | undefined, body: (steps: LifecycleSteps) => Promise<T>, admit?: (row: TenantModel) => void | Promise<void>): Promise<T> {
    return this.leased(id, async (lease) => {
      const here = await lifecycleBridges();
      const row = await requireRow(id);
      await admit?.(row);
      let state = row.lifecycleRecord();
      const running = state.operation;
      // A deletion may take over a provisioning that failed for good; nothing else takes over.
      if (running !== undefined && running.kind !== kind && !(kind === 'delete' && running.kind === 'provision')) {
        throw new TenantStateConflict(`tenancy-orm: tenant "${id}" is in the middle of ${running.kind}; finish it before ${kind}`);
      }
      const resumed = running?.kind === kind ? running : undefined;
      const done = new Set(resumed?.done ?? []);
      const why = reason ?? resumed?.reason;
      const head = { kind, startedAt: resumed?.startedAt ?? iso(this.now()), ...(why === undefined ? {} : { reason: why }) };
      const operation = (): LifecycleOperation => ({ ...head, done: [...done] });
      const save = async (next: TenantLifecycleState, fence: Readonly<Record<string, unknown>> = lease.fence): Promise<void> => {
        await writeLifecycle(id, next, fence);
        state = next;
        await lease.renew();
      };

      await firstWrite((fence) => save({ ...withBridges(state, here), operation: operation() }, fence), kind, lease, row, admit);
      const steps: LifecycleSteps = {
        step: async (name, fn) => {
          if (done.has(name)) return;
          try {
            await fn();
          } catch (err) {
            // The step's error is the one to report; a lost lease cannot write the failure.
            await save({ ...state, operation: { ...operation(), failed: { step: name, message: messageOf(err), at: iso(this.now()) } } }).catch(() => undefined);
            throw err;
          }
          done.add(name);
          await save({ ...state, operation: operation() });
        },
        record: (patch) => save({ ...state, ...patch, operation: operation() }),
      };

      const result = await body(steps);
      await save({ ...state, operation: undefined });
      return result;
    });
  }
}
