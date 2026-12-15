import { Container, Inject, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { ActionHookFailed, ActionRefused, Hooks } from '@spinajs/hooks';
import { deepFreeze, quote as q } from '@spinajs/util';

import { AdminGuard, AuthzAdmin, AuthzAdminFailure, AuthzEventSink, AuthzWriteHandler } from '../contracts/admin.js';
import { consistencyToken } from '../contracts/consistency.js';
import type { AuthzAdminOptions, AuthzAdminQuery, AuthzCommand, AuthzCommandFields, AuthzCommandOf, AuthzCommandResult, AuthzCommandRow, AuthzEvent, AuthzTx } from '../contracts/admin.js';
import { AuthzConfigError } from '../contracts/errors.js';
import { isPermission } from '../contracts/permission.js';
import type { Permission } from '../contracts/permission.js';
import { SYSTEM, principalKey } from '../contracts/principal.js';
import type { Principal, PrincipalRef, ResourceRef } from '../contracts/principal.js';
import { GLOBAL } from '../contracts/resource.js';
import { AuthzDomains, AuthzService } from '../contracts/service.js';
import type { ChangeBus, DecisionAudit } from '../contracts/service.js';
import type { AuthzClock } from '../host/clock.js';
import { pickNamed, resolveChain } from '../host/di.js';
import { DefaultAuthzDomains } from '../host/domains.js';
import { engineLog, thrownError } from '../host/log.js';
import { AuthzAdminBackend } from './backend.js';
import { ADMIN_DEFAULTS, mapPermission } from './config.js';
import type { AdminConfig, AdminPermissionMap } from './config.js';
import type { AdminCallContext } from './context.js';
import { checkListSupport } from './list-guard.js';
import { requirePermitted } from './permit.js';
import { PolicyWriteRefused, checkPolicyWrites } from './policy-guard.js';
import type { PolicyWriteNote, PolicyWriteVerdict } from './policy-guard.js';
import { bindContext, keptFailure, wasListChecked } from './refusals.js';
import { AuthzAdminReader } from './ports.js';
import { isObject } from '../engine/internal/util.js';
import { idempotencyKeyField, isValidField, reasonField } from '../schemas/fields.js';
// The default AuthzEventSink registration.
import './sink.js';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const SECRET_KEY = /token|secret|password/i;

type Applied = { readonly id?: string; readonly token?: string; readonly affected: number; readonly tags: readonly string[]; readonly events: readonly AuthzEvent[]; readonly row?: unknown };
type Checked = { readonly handler: AuthzWriteHandler; readonly permission: Permission; readonly resource: ResourceRef };
type OkResult = Extract<AuthzCommandResult, { ok: true }>;
/** What a sugar method needs from apply; checked inside the transaction. */
type Needs = { readonly row?: boolean; readonly token?: boolean };

interface Env {
  readonly where: string;
  readonly domain: string;
  readonly service: AuthzService;
  readonly cfg: AdminConfig;
  readonly guard: AdminGuard;
  readonly backend: AuthzAdminBackend;
  readonly clock: AuthzClock;
  readonly bus: ChangeBus | undefined;
  readonly audit: DecisionAudit | undefined;
  readonly hooks: Hooks;
}

interface BatchOutcome {
  readonly results: readonly AuthzCommandResult[];
  readonly rows: readonly unknown[];
  readonly replayed: boolean;
  readonly dryRun: boolean;
}

const describeError = (e: unknown): string => (e instanceof Error ? e.message : q(e));
const typeName = (t: unknown): string => (typeof t === 'function' && typeof t.name === 'string' ? t.name : '');
const className = (v: unknown): string => (isObject(v) ? typeName(v.constructor) : '') || q(v);
const kindOf = (c: unknown): AuthzCommand['kind'] => (isObject(c) && typeof c.kind === 'string' ? c.kind : q(isObject(c) ? c.kind : c)) as AuthzCommand['kind'];
const refOf = (p: Principal): PrincipalRef => Object.freeze({ type: p.type, id: p.id });
// The sugar kinds belong to models the core cannot see, so their commands are put together untyped.
const sugar = (kind: string, fields: object): AuthzCommand => ({ ...fields, kind }) as unknown as AuthzCommand;

/** A deep copy without keys that look like secrets; a link token never reaches events, audit or the idempotency store. */
function redact<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (!isObject(value)) return value;
  if (seen.has(value)) return '[circular]' as T;
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((v) => redact(v, seen)) as T;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k)) continue;
      Object.defineProperty(out, k, { value: redact(v, seen), enumerable: true, writable: true, configurable: true });
    }
    return out as T;
  } finally {
    seen.delete(value);
  }
}

/** Thrown inside the transaction to roll it back; never leaves execute. */
class Rollback extends Error {}

type BatchState = { failure?: { index: number; error: AuthzAdminFailure }; raced?: boolean; results?: OkResult[]; applied?: Applied[] };

/** The first step of a judged batch's transaction: batches of one domain run one at a time there, so an unchanged version means nothing committed since the guard judged. */
async function holdPinned(env: Env, verdict: PolicyWriteVerdict, pinned: number | undefined, tx: AuthzTx, state: BatchState, rollback: Rollback): Promise<void> {
  if (!verdict.judged || (await env.backend.readVersion(env.domain, tx)) === pinned) return;
  state.failure = { index: 0, error: new AuthzAdminFailure('conflict', 'the policy changed while this batch was being judged against it; send the batch again') };
  throw rollback;
}

/**
 * The command bus of design §6.6.2 for one domain container. Everything it needs it resolves on first use,
 * never in the constructor: the domain's AuthzService resolves this class during its own boot.
 */
@PerChildInstance()
@Injectable(AuthzAdmin)
@Inject(Container)
export class DefaultAuthzAdmin extends AuthzAdmin {
  private readonly log = engineLog('authz-admin');
  private envOnce: Promise<Env> | undefined;

  @Config('authz.admin.maxBatch', { defaultValue: ADMIN_DEFAULTS.maxBatch })
  protected MaxBatch: number;

  @Config('authz.admin.backend', { defaultValue: ADMIN_DEFAULTS.backend })
  protected Backend: string;

  @Config('authz.admin.guard.service')
  protected GuardService: string | undefined;

  @Config('authz.admin.permissions', { defaultValue: {} })
  protected Permissions: AdminPermissionMap;

  constructor(private readonly container: IContainer) {
    super();
  }

  async execute(actor: Principal, commands: readonly AuthzCommand[], opts?: AuthzAdminOptions): Promise<readonly AuthzCommandResult[]> {
    return (await this.run(actor, commands, opts, 'execute')).results;
  }

  async assign(actor: Principal, a: AuthzCommandFields<'assignment.grant'>, opts?: AuthzAdminOptions): Promise<AuthzCommandRow<'assignment.grant'>> {
    const { row } = await this.one(actor, sugar('assignment.grant', a), opts, { row: true });
    if (!isObject(row) || typeof row.id !== 'string') throw new AuthzConfigError('AuthzAdmin.assign: the handler of "assignment.grant" returned no Assignment row');
    return row;
  }

  async revoke(actor: Principal, id: string, opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, sugar('assignment.revoke', { id }), opts);
  }

  async createLink(actor: Principal, l: AuthzCommandFields<'link.create'>, opts?: AuthzAdminOptions): Promise<{ link: AuthzCommandRow<'link.create'>; token: string }> {
    const { result, row, replayed, dryRun } = await this.one(actor, sugar('link.create', l), opts, { row: true, token: true });
    if (replayed) throw new AuthzAdminFailure('conflict', 'the link token is shown once; this idempotency key already created the link', 'idempotencyKey');
    if (!isObject(row) || typeof row.id !== 'string') throw new AuthzConfigError('AuthzAdmin.createLink: the handler of "link.create" returned no LinkDef row');
    const link = row as AuthzCommandRow<'link.create'>;
    // A dry run returns token '': the link was rolled back, so no token was ever valid.
    if (dryRun) return { link, token: '' };
    if (typeof result.token !== 'string') throw new AuthzConfigError('AuthzAdmin.createLink: the handler of "link.create" returned no token');
    return { link, token: result.token };
  }

  async revokeLink(actor: Principal, id: string, opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, sugar('link.revoke', { id }), opts);
  }

  async setTags(actor: Principal, assignmentId: string, tags: readonly string[], opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, sugar('assignment.setTags', { id: assignmentId, tags }), opts);
  }

  async putRule(actor: Principal, rule: AuthzCommandOf<'rule.put'>['rule'], opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, sugar('rule.put', { rule }), opts);
  }

  async deleteRule(actor: Principal, id: string, opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, sugar('rule.delete', { id }), opts);
  }

  async putPolicy(actor: Principal, policy: AuthzCommandOf<'policy.put'>['policy'], opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, sugar('policy.put', { policy }), opts);
  }

  async deletePolicy(actor: Principal, id: string, opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, sugar('policy.delete', { id }), opts);
  }

  async setScopeAttributes(actor: Principal, scope: ResourceRef, patch: Readonly<Record<string, unknown>>, opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, { kind: 'scope.setAttributes', scope, patch }, opts);
  }

  async forgetScope(actor: Principal, scope: ResourceRef, opts?: AuthzAdminOptions): Promise<void> {
    await this.one(actor, { kind: 'scope.forget', scope }, opts);
  }

  async list(actor: Principal, query: AuthzAdminQuery): Promise<{ items: readonly unknown[]; total: number; next?: string }> {
    const env = await this.env();
    assertActor(actor, env.where, 'list');
    const readers = await this.readers(env.where);
    const qn = readQuery(query, readers);
    const ctx = this.context(env, actor, env.clock.now(), undefined, false);
    const resource = (qn as { scope?: ResourceRef }).scope ?? GLOBAL;
    const permission = mapPermission(env.cfg.permissions, `list.${qn.kind}`, resource.type, `authz:${qn.kind}.read`);
    await this.permit(env, actor, permission, resource);

    const reader = readers.get(qn.kind);
    if (!reader) throw new AuthzAdminFailure('not_found', `no AuthzAdminReader answers query kind ${q(qn.kind)}`, 'kind');
    return readerAnswer(await reader.list(qn, ctx), env.where, reader);
  }

  /** One command through run(); a failed result throws its error. */
  private async one(actor: Principal, command: AuthzCommand, opts: AuthzAdminOptions | undefined, needs: Needs = {}): Promise<{ result: OkResult; row: unknown; replayed: boolean; dryRun: boolean }> {
    const out = await this.run(actor, [command], opts, command.kind, needs);
    const r = out.results[0];
    if (!r) throw new AuthzConfigError(`AuthzAdmin: ${q(command.kind)} produced no result`);
    if (out.replayed && (out.results.length !== 1 || r.kind !== command.kind)) throw new AuthzAdminFailure('conflict', `idempotency key ${q(opts?.idempotencyKey)} belongs to another batch`, 'idempotencyKey');
    if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
    return { result: r, row: out.rows[0] ?? undefined, replayed: out.replayed, dryRun: out.dryRun };
  }

  private context(env: Env, actor: Principal, now: Date, reason: string | undefined, dryRun: boolean): AdminCallContext {
    return Object.freeze({
      domain: env.domain,
      now,
      authz: env.service,
      ...(reason === undefined ? {} : { reason }),
      actor,
      container: this.container,
      dryRun,
    });
  }

  private async permit(env: Env, actor: Principal, permission: Permission, resource: ResourceRef): Promise<void> {
    await requirePermitted(env.service, actor, permission, resource);
  }

  private async run(actor: Principal, commands: readonly AuthzCommand[], opts: AuthzAdminOptions | undefined, what: string, needs: Needs = {}): Promise<BatchOutcome> {
    const env = await this.env();
    assertActor(actor, env.where, what);
    assertBatch(env, commands);
    const options = readOptions(opts);
    const none = { rows: [], replayed: false, dryRun: options.dryRun };
    if (commands.length === 0) return { results: [], ...none };
    const list = frozenBatch(commands);

    const exec = async (final: readonly AuthzCommand[]): Promise<BatchOutcome> => (final.length === 0 ? { results: [], ...none } : this.runBatch(env, actor, final, options, what, needs, none));
    if (!env.hooks.has('authz.admin.batch')) return exec(list);

    // The hook narrows only: whatever it leaves in `commands` is size-checked, copied and frozen again, as the caller's batch was.
    let outcome: BatchOutcome | undefined;
    await mapRefusal('authz.admin.batch', () =>
      env.hooks.run(
        'authz.admin.batch',
        { actor, commands: list, opts: options },
        async (merged) => {
          assertBatch(env, merged.commands);
          outcome = await exec(frozenBatch(merged.commands));
          return { results: outcome.results, replayed: outcome.replayed, dryRun: outcome.dryRun };
        },
        { mutable: ['commands'] },
      ),
    );
    return outcome!;
  }

  private async runBatch(env: Env, actor: Principal, batch: readonly AuthzCommand[], options: ReturnType<typeof readOptions>, what: string, needs: Needs, none: Pick<BatchOutcome, 'rows' | 'replayed' | 'dryRun'>): Promise<BatchOutcome> {
    const list = [...batch];
    const now = env.clock.now();
    const ctx = this.context(env, actor, now, options.reason, options.dryRun);
    const actorKey = principalKey(actor);
    const key = options.dryRun ? undefined : options.idempotencyKey;
    if (key !== undefined) {
      const stored = await env.backend.recall(env.domain, actorKey, key, now);
      if (stored !== undefined) return { results: structuredClone(stored.results), rows: structuredClone(stored.rows), replayed: true, dryRun: false };
    }

    // Phase A, outside the transaction: validate and the permission check, then the authz.admin.command hooks (ListSupportHook among them).
    const handlers = await this.handlers(env.where);
    const checked: Checked[] = [];
    for (const [i, c] of list.entries()) {
      try {
        let command = c;
        let verdict = await this.check(env, handlers, actor, command, ctx);
        // The command a hook leaves meets validate() and the permission check again; the guard sees the changed one too.
        if (env.hooks.has('authz.admin.command')) {
          const seen = fingerprint(command);
          bindContext(command, ctx);
          await mapRefusal('authz.admin.command', () =>
            env.hooks.run(
              'authz.admin.command',
              { actor, command },
              async (merged) => {
                // The output is a copy: an after hook can change a Date in place, and phase B applies only `command`.
                // ListSupportHook always runs, so a command no hook changed is not checked twice. deepFreeze does not stop
                // a hook from changing a Date in place, so identity alone proves nothing; the fingerprint shows that change.
                if (merged.command === command && seen !== undefined && fingerprint(merged.command) === seen) return { command: frozenCommand(command, i) };
                command = frozenCommand(merged.command, i);
                verdict = await this.check(env, handlers, actor, command, ctx);
                // A hook that ran after ListSupportHook replaced the command it judged.
                if (!wasListChecked(merged.command)) await checkListSupport(command, ctx);
                return { command: frozenCommand(command, i) };
              },
              { mutable: ['command'] },
            ),
          );
        }
        list.splice(i, 1, command);
        checked.push(verdict);
      } catch (e) {
        if (e instanceof AuthzAdminFailure) return { results: failedAt(list, i, e), ...none };
        throw e;
      }
    }

    // After the permission checks, so an actor who may not write learns nothing about the policy.
    const pinned: { version?: number } = {};
    const pin = async (): Promise<void> => {
      if (pinned.version !== undefined) return;
      pinned.version = await env.backend.readVersion(env.domain);
      for (const model of env.service.models()) await model.refresh?.();
    };
    let verdict: PolicyWriteVerdict;
    try {
      verdict = await checkPolicyWrites(list, ctx, pin);
    } catch (e) {
      if (e instanceof PolicyWriteRefused) return { results: failedAt(list, e.index, e), ...none };
      throw e;
    }
    if (verdict.judged && pinned.version === undefined) throw new AuthzConfigError(`${env.where}: a PolicyWriteGuard judged a batch without calling pin()`);

    // Phase B: the guard runs inside the transaction so that it sees the batch's own earlier writes.
    const rollback = new Rollback('rollback');
    const state: BatchState = {};
    try {
      await env.backend.transaction(env.domain, async (tx: AuthzTx) => {
        await holdPinned(env, verdict, pinned.version, tx, state, rollback);
        const applied: Applied[] = [];
        for (const [i, c] of list.entries()) {
          try {
            if (actor !== SYSTEM) await env.guard.check(actor, c, ctx);
            const a = appliedOf(await checked[i].handler.apply(c, ctx, tx), c.kind, env.where);
            // Checked here, not by the caller: a missing row or token must roll the write back.
            if (needs.row && !(isObject(a.row) && typeof a.row.id === 'string')) throw new AuthzConfigError(`${env.where}: AuthzAdmin.${what}: the handler of ${q(c.kind)} returned no row with an id`);
            if (needs.token && typeof a.token !== 'string') throw new AuthzConfigError(`${env.where}: AuthzAdmin.${what}: the handler of ${q(c.kind)} returned no token`);
            applied.push(a);
          } catch (e) {
            if (e instanceof AuthzAdminFailure) {
              state.failure = { index: i, error: e };
              throw rollback;
            }
            throw e;
          }
        }
        const version = await env.backend.bumpVersion(env.domain, tx);
        const consistency = options.consistency && typeof version === 'number' ? consistencyToken(version) : undefined;
        const results = applied.map((a, i) => okResult(list[i].kind, a, consistency, notesFor(verdict.notes, i)));
        const rows = applied.map((a) => (a.row === undefined ? null : redact(a.row)));
        if (key !== undefined && (await env.backend.remember(env.domain, actorKey, key, { results: results.map(withoutToken), rows }, new Date(now.getTime() + IDEMPOTENCY_TTL_MS), tx)) === 'exists') {
          state.raced = true;
          throw rollback;
        }
        state.results = results;
        state.applied = applied;
        if (options.dryRun) throw rollback;
      });
    } catch (e) {
      // A backend may wrap the rejection of fn.
      if (e !== rollback && !(isObject(e) && (e as { cause?: unknown }).cause === rollback)) throw e;
    }

    if (state.failure) return { results: failedAt(list, state.failure.index, state.failure.error), ...none };
    if (state.raced) {
      const stored = await env.backend.recall(env.domain, actorKey, key!, now);
      if (stored === undefined) throw new AuthzConfigError(`${env.where}: idempotency key ${q(key)} was taken by another batch whose results the backend no longer holds`);
      return { results: structuredClone(stored.results), rows: structuredClone(stored.rows), replayed: true, dryRun: false };
    }
    if (!state.results || !state.applied) throw new AuthzConfigError(`${env.where}: ${className(env.backend)}.transaction() ended without running the batch`);
    const applied = state.applied;
    const rows = applied.map((a) => a.row);
    if (options.dryRun) return { results: state.results.map(withoutToken), rows, replayed: false, dryRun: true };
    await this.afterCommit(env, actor, list, checked, applied, ctx);
    return { results: state.results, rows, replayed: false, dryRun: false };
  }

  private async check(env: Env, handlers: ReadonlyMap<string, AuthzWriteHandler>, actor: Principal, c: AuthzCommand, ctx: AdminCallContext): Promise<Checked> {
    const kind = kindOf(c);
    const handler = handlers.get(kind);
    if (!handler) throw new AuthzAdminFailure('not_found', `no AuthzWriteHandler handles command kind ${q(kind)}`);
    await handler.validate(c, ctx);
    const wanted: unknown = await handler.permission(c, ctx);
    if (!isObject(wanted) || typeof wanted.permission !== 'string' || !isObject(wanted.resource) || typeof wanted.resource.type !== 'string') {
      throw new AuthzConfigError(`${env.where}: ${className(handler)}.permission() for ${q(kind)} must return { permission, resource }, got ${q(wanted)}`);
    }
    const resource = wanted.resource as unknown as ResourceRef;
    const permission = mapPermission(env.cfg.permissions, kind, resource.type, wanted.permission);
    await this.permit(env, actor, permission, resource);
    return { handler, permission, resource };
  }

  /** Bus, sinks and audit; the batch is committed, so their failures are logged, never thrown. */
  private async afterCommit(env: Env, actor: Principal, list: readonly AuthzCommand[], checked: readonly Checked[], applied: readonly Applied[], ctx: AdminCallContext): Promise<void> {
    const actorRef = refOf(actor);
    const fail = (step: string) => (e: unknown) => this.log.error({ error: thrownError(e), domain: env.domain, step }, 'Authz domain ${domain}: ${step} after a committed admin batch failed');

    const tags = [...new Set(applied.flatMap((a) => a.tags))];
    if (env.bus) {
      try {
        await env.bus.publish(Object.freeze({ domain: env.domain, tags: Object.freeze(tags), actor: actorRef, at: new Date(ctx.now.getTime()) }));
      } catch (e) {
        fail('ChangeBus.publish')(e);
      }
    }

    let events: readonly AuthzEvent[] = [];
    try {
      events = deepFreeze(applied.flatMap((a) => a.events).map((e): AuthzEvent => ({ type: e.type, domain: env.domain, actor: { ...actorRef }, at: new Date(ctx.now.getTime()), data: redact(e.data) })));
    } catch (e) {
      fail('preparing the AuthzEvents')(e);
    }
    if (events.length > 0) {
      let sinks: AuthzEventSink[] = [];
      try {
        sinks = await resolveChain(this.container, AuthzEventSink);
      } catch (e) {
        fail('resolving the AuthzEventSinks')(e);
      }
      for (const sink of sinks) {
        try {
          await sink.publish(events);
        } catch (e) {
          fail(`${className(sink)}.publish`)(e);
        }
      }
    }

    if (env.audit) {
      for (const [i, c] of list.entries()) {
        try {
          await env.audit.record({ kind: 'admin', principal: actorRef, permission: checked[i].permission, resource: checked[i].resource, ...(ctx.reason === undefined ? {} : { reason: ctx.reason }), command: redact(c) });
        } catch (e) {
          fail('DecisionAudit.record')(e);
        }
      }
    }
  }

  /** Built on first use and kept, so a later guard, backend or `authz.admin` change is not picked up; a failed build is retried. */
  private env(): Promise<Env> {
    if (this.envOnce === undefined) {
      const once = this.buildEnv();
      this.envOnce = once;
      once.catch(() => {
        if (this.envOnce === once) this.envOnce = undefined;
      });
    }
    return this.envOnce;
  }

  private async buildEnv(): Promise<Env> {
    const c = this.container;
    if (!isObject(c) || typeof c.resolve !== 'function') throw new AuthzConfigError('DefaultAuthzAdmin needs the container it is resolved in');
    const service = (await c.resolve(AuthzService)) as AuthzService;
    const domain = service.domain;
    const where = `Authz domain ${q(domain)}`;
    const cfg: AdminConfig = Object.freeze({ maxBatch: this.MaxBatch, backend: this.Backend, permissions: this.Permissions, ...(this.GuardService === undefined ? {} : { guard: this.GuardService }) });

    if (cfg.guard === undefined) throw new AuthzConfigError(`${where}: authz.admin.guard.service is not set; AuthzAdmin refuses every call until it names a registered AdminGuard class`);
    const guard = await pickNamed(c, AdminGuard, cfg.guard, 'authz.admin.guard.service', where);
    if (!isObject(guard) || typeof guard.check !== 'function') throw new AuthzConfigError(`${where}: authz.admin.guard.service resolved to ${q(guard)}, which has no check()`);
    const backend = await pickNamed(c, AuthzAdminBackend, cfg.backend, 'authz.admin.backend', where);
    if (!isObject(backend) || typeof backend.transaction !== 'function') throw new AuthzConfigError(`${where}: authz.admin.backend resolved to ${q(backend)}, which has no transaction()`);

    const domains: unknown = await c.resolve(AuthzDomains);
    if (!(domains instanceof DefaultAuthzDomains)) throw new AuthzConfigError(`${where}: DefaultAuthzAdmin needs DefaultAuthzDomains as the AuthzDomains singleton`);
    // The clock, bus and audit the domain's AuthzService booted with.
    const hooks = await c.resolve<Hooks>(Hooks);
    return { where, domain, service, cfg, guard, backend, clock: domains.clock(domain), bus: domains.bus(domain), audit: domains.audit(domain), hooks };
  }

  private async readers(where: string): Promise<ReadonlyMap<string, AuthzAdminReader>> {
    const readers = new Map<string, AuthzAdminReader>();
    for (const r of await resolveChain(this.container, AuthzAdminReader)) {
      if (!isObject(r) || !Array.isArray(r.kinds) || typeof r.list !== 'function') throw new AuthzConfigError(`${where}: ${className(r)} is not an AuthzAdminReader (kinds, list)`);
      for (const kind of r.kinds) {
        const other = readers.get(kind);
        if (other !== undefined && other !== r) throw new AuthzConfigError(`${where}: two AuthzAdminReaders claim query kind ${q(kind)}: ${className(other)} and ${className(r)}`);
        readers.set(kind, r);
      }
    }
    return readers;
  }

  private async handlers(where: string): Promise<ReadonlyMap<string, AuthzWriteHandler>> {
    const map = new Map<string, AuthzWriteHandler>();
    for (const h of await resolveChain(this.container, AuthzWriteHandler)) {
      if (!isObject(h) || !Array.isArray(h.kinds) || typeof h.validate !== 'function' || typeof h.permission !== 'function' || typeof h.apply !== 'function') {
        throw new AuthzConfigError(`${where}: ${className(h)} is not an AuthzWriteHandler (kinds, validate, permission, apply)`);
      }
      for (const kind of h.kinds) {
        const other = map.get(kind);
        if (other !== undefined && other !== h) throw new AuthzConfigError(`${where}: two AuthzWriteHandlers claim command kind ${q(kind)}: ${className(other)} and ${className(h)}`);
        map.set(kind, h);
      }
    }
    return map;
  }
}

function readOptions(opts: unknown): { readonly reason?: string; readonly idempotencyKey?: string; readonly dryRun: boolean; readonly consistency: boolean } {
  if (opts === undefined || opts === null) return Object.freeze({ dryRun: false, consistency: false });
  if (!isObject(opts)) throw new AuthzAdminFailure('invalid_batch', `options must be an object, got ${q(opts)}`);
  const { reason, idempotencyKey, dryRun, consistency } = opts;
  if (reason !== undefined && !isValidField(reasonField, reason)) throw new AuthzAdminFailure('invalid_batch', `reason must be a string of at most ${reasonField.maxLength} characters`, 'reason');
  if (idempotencyKey !== undefined && !isValidField(idempotencyKeyField, idempotencyKey)) throw new AuthzAdminFailure('invalid_batch', `idempotencyKey must be a non-empty string of at most ${idempotencyKeyField.maxLength} characters`, 'idempotencyKey');
  if (dryRun !== undefined && typeof dryRun !== 'boolean') throw new AuthzAdminFailure('invalid_batch', 'dryRun must be a boolean', 'dryRun');
  if (consistency !== undefined && typeof consistency !== 'boolean') throw new AuthzAdminFailure('invalid_batch', 'consistency must be a boolean', 'consistency');
  return Object.freeze({
    ...(reason === undefined ? {} : { reason }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    dryRun: dryRun === true,
    consistency: consistency === true,
  });
}

function appliedOf(out: unknown, kind: string, where: string): Applied {
  const bad = (what: string): never => {
    throw new AuthzConfigError(`${where}: the handler of ${q(kind)} returned ${what} from apply()`);
  };
  if (!isObject(out)) return bad(q(out));
  if (typeof out.affected !== 'number' || !Number.isInteger(out.affected) || out.affected < 0) bad(`affected ${q(out.affected)}`);
  if (!Array.isArray(out.tags) || !out.tags.every((t) => typeof t === 'string')) bad('tags that are not an array of strings');
  if (!Array.isArray(out.events) || !out.events.every((e) => isObject(e) && typeof e.type === 'string' && isObject(e.data))) bad('events without a type and a data object');
  if (out.id !== undefined && typeof out.id !== 'string') bad(`id ${q(out.id)}`);
  if (out.token !== undefined && typeof out.token !== 'string') bad('a token that is not a string');
  if (out.row !== undefined && !isObject(out.row)) bad(`row ${q(out.row)}`);
  return out as unknown as Applied;
}

/** What a reader returned, checked: `{ items, total }`, and a `next` only when it is a cursor. */
function readerAnswer(out: unknown, where: string, reader: AuthzAdminReader): { items: readonly unknown[]; total: number; next?: string } {
  if (!isObject(out) || !Array.isArray(out.items) || typeof out.total !== 'number' || !Number.isInteger(out.total) || out.total < 0) throw new AuthzConfigError(`${where}: ${className(reader)}.list() must return { items, total }, got ${q(out)}`);
  const next = out.next;
  if (next === undefined) return { items: out.items as unknown[], total: out.total };
  if (typeof next !== 'string' || next === '') throw new AuthzConfigError(`${where}: ${className(reader)}.list() returned a next that is not a non-empty string: ${q(next)}`);
  return { items: out.items as unknown[], total: out.total, next };
}

function assertActor(actor: unknown, where: string, what: string): asserts actor is Principal {
  if (!isObject(actor) || typeof actor.type !== 'string' || typeof actor.id !== 'string') throw new AuthzConfigError(`${where}: AuthzAdmin.${what} needs a principal as the actor, got ${q(actor)}`);
}

// The first-party models' kinds stay known without their reader, so a missing reader answers not_found, not invalid_query.
const FIRST_PARTY_QUERY_KINDS: ReadonlySet<string> = new Set(['assignments', 'links', 'rules', 'policies', 'attributes', 'holders']);
const DEFAULT_PAGE = Object.freeze({ limit: 50, offset: 0 });

function copyOf(v: unknown): unknown {
  try {
    return structuredClone(v);
  } catch (e) {
    throw new AuthzAdminFailure('invalid_query', `a query must be plain data: ${describeError(e)}`);
  }
}
const MAX_LIMIT = 500;

/** A copy of the query with its page normalised; malformed input is an AuthzAdminFailure('invalid_query'). */
function readQuery(query: unknown, readers: ReadonlyMap<string, unknown>): AuthzAdminQuery {
  const bad = (message: string, field?: string): never => {
    throw new AuthzAdminFailure('invalid_query', message, field);
  };
  if (!isObject(query)) return bad(`a query must be an object, got ${q(query)}`);
  const kind = query.kind;
  const known = new Set([...FIRST_PARTY_QUERY_KINDS, ...readers.keys()]);
  if (typeof kind !== 'string' || !known.has(kind)) return bad(`a query needs a kind of ${[...known].join(', ')}, got ${q(kind)}`, 'kind');
  const scope = query.scope;
  if (scope !== undefined && (!isObject(scope) || typeof scope.type !== 'string' || (scope.id !== undefined && typeof scope.id !== 'string'))) bad(`scope must be a resource ref, got ${q(scope)}`, 'scope');
  if (kind === 'attributes') {
    if (scope === undefined) bad('an attributes query needs a scope', 'scope');
    return { kind, scope: copyOf(scope) } as AuthzAdminQuery;
  }
  if (kind === 'holders') {
    if (scope === undefined) bad('a holders query needs a scope', 'scope');
    if (!isPermission(query.permission)) bad(`permission must be a permission name, got ${q(query.permission)}`, 'permission');
    if (query.expandSets !== undefined && typeof query.expandSets !== 'boolean') bad(`expandSets must be a boolean, got ${q(query.expandSets)}`, 'expandSets');
  }
  let page: { limit: number; offset: number; after?: string } = { ...DEFAULT_PAGE };
  if (query.page !== undefined) {
    const p = query.page;
    if (!isObject(p)) return bad(`page must be { limit, offset }, got ${q(p)}`, 'page');
    const limit = p.limit ?? DEFAULT_PAGE.limit;
    const offset = p.offset ?? DEFAULT_PAGE.offset;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) bad(`page.limit must be an integer >= 1, got ${q(limit)}`, 'page.limit');
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) bad(`page.offset must be an integer >= 0, got ${q(offset)}`, 'page.offset');
    const after = p.after;
    if (after !== undefined && (typeof after !== 'string' || after === '')) bad(`page.after must be a non-empty string, got ${q(after)}`, 'page.after');
    if (after !== undefined && (offset as number) > 0) bad('page.after replaces page.offset: give one of them', 'page.after');
    page = { limit: Math.min(limit as number, MAX_LIMIT), offset: offset as number, ...(after === undefined ? {} : { after: after as string }) };
  }
  return { ...(copyOf(query) as object), page } as unknown as AuthzAdminQuery;
}

/** The refusal of a before hook as the failure every admin caller already handles; errors of other actions run inside the impl pass through. */
/** The command as JSON (a Date as its ISO string), or undefined when it has none. */
function fingerprint(c: unknown): string | undefined {
  try {
    return JSON.stringify(c);
  } catch {
    return undefined;
  }
}

async function mapRefusal<T>(action: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ActionRefused && e.action === action) throw keptFailure(e) ?? new AuthzAdminFailure(`hook:${e.code}`, e.message);
    if (e instanceof ActionHookFailed && e.action === action) throw new AuthzAdminFailure('hook_error', `an action hook failed on ${e.action}`);
    throw e;
  }
}

function assertBatch(env: Env, commands: unknown): asserts commands is readonly AuthzCommand[] {
  if (!Array.isArray(commands)) throw new AuthzAdminFailure('invalid_batch', 'commands must be an array');
  if (commands.length > env.cfg.maxBatch) throw new AuthzAdminFailure('invalid_batch', `a batch holds at most ${env.cfg.maxBatch} commands (authz.admin.maxBatch), got ${commands.length}`);
}

function frozenCommand(c: unknown, index: number): AuthzCommand {
  try {
    if (!isObject(c) || typeof c.kind !== 'string') throw new TypeError('a command is an object with a kind');
    return deepFreeze<AuthzCommand>(structuredClone(c as unknown as AuthzCommand));
  } catch (e) {
    throw new AuthzAdminFailure('invalid_batch', `command ${index} is not plain data: ${describeError(e)}`, String(index));
  }
}

/** One frozen copy: the command checked is the command applied, audited and evented. */
function frozenBatch(commands: readonly AuthzCommand[]): readonly AuthzCommand[] {
  return Object.freeze(
    commands.map((c, i) => {
      try {
        return deepFreeze<AuthzCommand>(structuredClone(c));
      } catch (e) {
        throw new AuthzAdminFailure('invalid_batch', `command ${i} is not plain data: ${describeError(e)}`, String(i));
      }
    }),
  );
}

/** A note without an index is about the batch and goes to its first result. */
const notesFor = (notes: readonly PolicyWriteNote[], index: number): string[] => notes.filter((n) => (n.index ?? 0) === index).map((n) => n.text);

function okResult(kind: AuthzCommand['kind'], a: Applied, consistency: string | undefined, notes: readonly string[]): OkResult {
  return { ok: true, kind, ...(a.id === undefined ? {} : { id: a.id }), ...(a.token === undefined ? {} : { token: a.token }), affected: a.affected, ...(consistency === undefined ? {} : { consistency }), ...(notes.length === 0 ? {} : { notes }) };
}

function withoutToken(r: OkResult): OkResult {
  const { token: _token, ...rest } = r;
  return rest;
}

function failedAt(list: readonly AuthzCommand[], index: number, e: AuthzAdminFailure): AuthzCommandResult[] {
  const out: AuthzCommandResult[] = list.slice(0, index).map((c) => ({ ok: true, kind: c.kind, affected: 0 }));
  const detail = e instanceof PolicyWriteRefused ? e.detail : undefined;
  out.push({ ok: false, kind: kindOf(list[index]), error: { code: e.code, message: e.message, ...(e.field === undefined ? {} : { field: e.field }), ...(detail === undefined ? {} : { detail }) } });
  return out;
}
