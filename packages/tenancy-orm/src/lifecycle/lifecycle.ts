import { DI, Injectable } from '@spinajs/di';
import { DbClock } from '@spinajs/durable';
import { ConcurrencyConflict, InvalidArgument, InvalidOperation, NotSupported, ResourceDuplicated } from '@spinajs/exceptions';
import { checkTenantSettings, isTenantId, tenantChanged, tenantRef, tenantRegistry } from '@spinajs/tenancy';
import { Orm } from '@spinajs/orm';
import type { MigrationResolveAction } from '@spinajs/orm';
import type { TenantPlacement, TenantRecord } from '@spinajs/tenancy';
import { DateTime } from 'luxon';
import { isDeepStrictEqual } from 'node:util';

import { TENANT_MODEL } from '../models/TenantModel.js';
import type { TenantModel } from '../models/TenantModel.js';
import { storableSettings } from '../settings.js';
import { canTransition } from '../state-machine.js';
import { TenantStateService } from '../states.js';
import { announce, inTenant, messageOf, reasonOf, refuseTenantScope } from './announce.js';
import { TenantLifecycle, TenantSeeder } from './contracts.js';
import type { ExportReport, MigrationReport, TenantProvisionInput } from './contracts.js';
import { assertDomainsFree, normalizeDomains } from './domains.js';
import { LIFECYCLE_LEASE_MS, claimLifecycle } from './lease.js';
import type { LifecycleLease } from './lease.js';
import { assertSchemaFree, checkTenantSchema, migrateTenantSchema, placedBaseDrivers, releaseTenantConnections, resolveTenantMigration, tenantSchemaOf } from './placement.js';
import { TenantProvisioner, newSchemaToken, schemaMarkText } from './provisioner.js';
import { exportTargetOf, exportTenantData } from './export.js';
import { iso, requireRow, writeLifecycle } from './record.js';
import type { LifecycleOperation, LifecycleOperationKind, TenantLifecycleState, TenantSuspension } from './state.js';
import { withSystemScope } from './system.js';
import { tenantDataPlan } from './walker.js';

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
  throw new InvalidOperation(`tenancy-orm: tenant "${row.id}" is ${row.state}; ${row.state === 'provisioning' ? 'provision() migrates it' : 'a tenant on its way out is not migrated'}`);
}

function assertExportable(row: TenantModel): void {
  if (row.state === 'active' || row.state === 'suspended') return;
  throw new InvalidOperation(`tenancy-orm: tenant "${row.id}" is ${row.state}; only an active or suspended tenant is exported`);
}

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
    return this.operate(plan.id, 'provision', undefined, body, (current) => this.assertResumable(current, plan));
  }

  public async suspend(id: string, reason: string): Promise<void> {
    refuseTenantScope('suspend');
    const why = reasonOf(reason, 'suspend');
    await DI.resolve(DbClock).sync();
    await this.moveSuspension(id, 'suspended', { reason: why, at: iso(this.now()) });
    await releaseTenantConnections(await DI.resolve(Orm), id);
  }

  public async resume(id: string): Promise<void> {
    refuseTenantScope('resume');
    await this.moveSuspension(id, 'active', null);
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
      const { executed, applied } = await migrateTenantSchema(await DI.resolve(Orm), placement.schema);
      const state = (await requireRow(id)).lifecycleRecord();
      await writeLifecycle(id, { ...state, migrated: applied }, lease.fence);
      return { tenant: row.id, status: executed.length > 0 ? 'migrated' : 'current', schema: placement.schema, executed };
    });
  }

  public async export(id: string, target: { fs: string; path: string }): Promise<ExportReport> {
    refuseTenantScope('export');
    const where = exportTargetOf(target);
    const row = await requireRow(id);
    assertExportable(row);
    const plan = tenantDataPlan(await DI.resolve(Orm));

    return this.leased(id, async (lease) => {
      // A deletion may have claimed and released the tenant since the read above.
      const held = await requireRow(id);
      assertExportable(held);
      const record = toTenantRecord(held);
      const now = () => this.now();
      const beat = () => lease.renew();
      const report = await withSystemScope(() => inTenant(id, () => exportTenantData(plan, record, where, now, beat)));
      const state = (await requireRow(id)).lifecycleRecord();
      await writeLifecycle(id, { ...state, exports: [...(state.exports ?? []), { fs: where.fs, path: where.path, at: report.at }] }, lease.fence);
      return report;
    });
  }

  public delete(_id: string, _options: { reason: string; keepExport?: boolean }): Promise<void> {
    return Promise.reject(new NotSupported('tenancy-orm: delete() arrives with v4-tl-03b-tenant-delete'));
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
      throw new InvalidOperation(`tenancy-orm: tenant "${row.id}" is ${row.state}; only a provisioning that did not finish is provisioned again`);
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
      const { applied } = await migrateTenantSchema(orm, schema);
      await steps.record({ migrated: applied });
    });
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
        `tenancy-orm: the schema "${schema}" is not marked for this row of tenant "${id}" on connection ${base.Options.Name}${mark === null ? `; if it is this tenant's, mark it: ${base.schemaCommentStatement(schema, schemaMarkText(id, token))}` : ''}; nothing was migrated`,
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
      await this.admitSuspension(await requireRow(id), to);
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
        throw new InvalidOperation(`tenancy-orm: tenant "${row.id}" is already suspended`);
      }
      if (!canTransition(row.state, to)) throw new InvalidOperation(`tenancy-orm: tenant "${row.id}" cannot go from ${row.state} to suspended`);
      return;
    }
    if (row.state !== 'suspended') throw new InvalidOperation(`tenancy-orm: tenant "${row.id}" is ${row.state}; only a suspended tenant resumes`);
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
  protected operate<T>(id: string, kind: LifecycleOperationKind, reason: string | undefined, body: (steps: LifecycleSteps) => Promise<T>, admit?: (row: TenantModel) => void): Promise<T> {
    return this.leased(id, async (lease) => {
      const row = await requireRow(id);
      admit?.(row);
      let state = row.lifecycleRecord();
      const running = state.operation;
      // A deletion may take over a provisioning that failed for good; nothing else takes over.
      if (running !== undefined && running.kind !== kind && !(kind === 'delete' && running.kind === 'provision')) {
        throw new InvalidOperation(`tenancy-orm: tenant "${id}" is in the middle of ${running.kind}; finish it before ${kind}`);
      }
      const resumed = running?.kind === kind ? running : undefined;
      const done = new Set(resumed?.done ?? []);
      const why = reason ?? resumed?.reason;
      const head = { kind, startedAt: resumed?.startedAt ?? iso(this.now()), ...(why === undefined ? {} : { reason: why }) };
      const operation = (): LifecycleOperation => ({ ...head, done: [...done] });
      const save = async (next: TenantLifecycleState): Promise<void> => {
        await writeLifecycle(id, next, lease.fence);
        state = next;
        await lease.renew();
      };

      await save({ ...state, operation: operation() });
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
