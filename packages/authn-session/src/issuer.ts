import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { DateTime } from 'luxon';
import { _check_arg, _custom, _is_string, _max_length, _non_empty, _try_check_arg } from '@spinajs/util';
import { sha256 } from '@spinajs/util/crypto';
import { Autoinject, Container, DI, Injectable, PerChildInstance } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { AutoinjectService, Config } from '@spinajs/configuration';
import './register-schema.js';
import { SessionIssuer, SessionKeys, resolveSession } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef, PrincipalRef, Session, SessionFactsChange, SessionHandle } from '@spinajs/authn/contracts';
import { isValidField, sessionHandleField } from '@spinajs/authn/schemas';
import { SessionExpirationProvider, SessionProvider, SessionWriteConflict } from './contracts.js';
import type { ISession } from './contracts.js';
import { UserSession } from './session.js';
import { refMatches } from './match.js';

/** Client IP shown by `list`; set by the HTTP layer through `set` (the issuer takes no request context). */
export const SESSION_IP_KEY = SessionKeys.Ip.name;

/** Client user agent shown by `list`; set like SESSION_IP_KEY. */
export const SESSION_USER_AGENT_KEY = SessionKeys.UserAgent.name;

/**
 * In `restore(...).data` of a pending session only: the MFA steps it waits for, a frozen,
 * non-empty `readonly string[]`. Absent when the session was issued with no steps: the flow
 * then picks them from the subject's enrolled factors and must never elevate on no step.
 * Reserved, so `set` refuses it.
 */
export const SESSION_PENDING_STEPS_KEY = SessionKeys.PendingSteps.name;

const RESERVED_PREFIX = 'authn:';
const FACTS_KEY = 'authn:facts';
const PENDING_KEY = 'authn:pending';
const LAST_SEEN_KEY = 'authn:lastSeenAt';
const TENANT_KEY = 'authn:tenant';

// @spinajs/tenancy's TENANT_ID_PATTERN: the scope is read from the shared store by name, without a dependency on tenancy.
const TENANT_ID = /^[a-z0-9_-]{1,64}$/;

/** The tenant scope `@spinajs/tenancy` keeps in the shared request store: the tenant id, '*' across all tenants. */
function ambientTenant(): string | undefined {
  const scope: unknown = (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).getStore()?.Tenant;
  if (scope === null || typeof scope !== 'object') return undefined;
  const kind: unknown = Reflect.get(scope, 'kind');
  if (kind === 'all') return '*';
  const tenant: unknown = kind === 'tenant' ? Reflect.get(scope, 'tenant') : undefined;
  const id: unknown = tenant !== null && typeof tenant === 'object' ? Reflect.get(tenant, 'id') : undefined;
  return typeof id === 'string' && TENANT_ID.test(id) ? id : undefined;
}

/** Binds `data` to the ambient tenant scope; with none, the binding the session had stays. */
function bindTenant(data: Map<string, unknown>): void {
  const tenant = ambientTenant();
  if (tenant !== undefined) data.set(TENANT_KEY, tenant);
}

/** ISession.Tenant of a row holding `data`: the bound tenant id; none for no binding and for '*'. */
function tenantOfData(data: ReadonlyMap<string, unknown>): string | undefined {
  const tenant = data.get(TENANT_KEY);
  return typeof tenant === 'string' && TENANT_ID.test(tenant) ? tenant : undefined;
}

/** Typed row members. */
const REFUSED_KEYS = new Set(['Subject', 'State', 'Impersonator']);

const MAX_RAW_ID_LENGTH = 128;
const HANDLE_DOMAIN = 'spinajs:authn-session:handle\0';

interface StoredFacts {
  method: string;
  strategy: string;
  assurance: 'aal1' | 'aal2';
  mfa: string[];
  authenticatedAt: number;
  mfaAt?: number;
  external?: { provider: string; sid?: string };
}

export const storageKeyOf = (rawId: string): string => sha256(rawId);

/** ISession.ExternalKey of a session issued from `provider` with IdP session id `sid`. */
const externalKeyOf = (provider: string, sid: string): string => sha256(`${provider}\0${sid}`);

const MAX_EXTERNAL_LENGTH = 255;

const isExternalPart = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_EXTERNAL_LENGTH;

const PEEKING = new AsyncLocalStorage<true>();

/**
 * Runs `fn` with every DefaultSessionIssuer.restore in it working as `peek`: a background re-check (a socket's
 * revalidation sweep) is no user activity, and code it calls, such as AuthnImpersonationService, restores again.
 */
export function peekingSessions<T>(fn: () => Promise<T>): Promise<T> {
  return PEEKING.run(true, fn);
}

/** Storage key of a handle, or null for a malformed one. */
const keyOf = (h: SessionHandle | undefined): string | null => {
  const id: unknown = h?.id;
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_RAW_ID_LENGTH ? storageKeyOf(id) : null;
};

/** The listed handle: one-way from the storage key, never the key or the raw id. */
export const sessionHandleOf = (storageKey: string): string => sha256(HANDLE_DOMAIN + storageKey);

const ref = (r: IdentityRef | PrincipalRef): IdentityRef => ({ type: r.type, id: r.id });

/** A well-formed external block, or undefined: a stored row is read as untrusted input. */
function externalOf(v: unknown): StoredFacts['external'] {
  const e = v as { provider?: unknown; sid?: unknown } | null | undefined;
  if (!e || typeof e !== 'object' || !isExternalPart(e.provider)) {
    return undefined;
  }
  return isExternalPart(e.sid) ? { provider: e.provider, sid: e.sid } : { provider: e.provider };
}

function toStored(f: AuthnFacts): StoredFacts {
  const external = externalOf(f.external);
  return { method: f.method, strategy: f.strategy, assurance: f.assurance, mfa: [...f.mfa], authenticatedAt: f.authenticatedAt.getTime(), ...(f.mfaAt ? { mfaAt: f.mfaAt.getTime() } : {}), ...(external ? { external } : {}) };
}

/** ISession.ExternalKey of a row holding these facts. */
function externalKeyOfStored(f: StoredFacts | null): string | undefined {
  const external = externalOf(f?.external);
  return external?.sid !== undefined ? externalKeyOf(external.provider, external.sid) : undefined;
}

function pendingStepsOf(v: unknown): readonly string[] | null {
  const steps = (v as { steps?: unknown } | undefined)?.steps;
  const known = Array.isArray(steps) ? steps.filter((s): s is string => typeof s === 'string') : [];
  return known.length > 0 ? Object.freeze(known) : null;
}

function readStored(v: unknown): StoredFacts | null {
  const f = v as Partial<StoredFacts> | undefined;
  if (!f || typeof f.method !== 'string' || typeof f.strategy !== 'string' || (f.assurance !== 'aal1' && f.assurance !== 'aal2') || !Array.isArray(f.mfa) || typeof f.authenticatedAt !== 'number') {
    return null;
  }
  return f as StoredFacts;
}

@PerChildInstance()
@Injectable(SessionIssuer)
export class DefaultSessionIssuer extends SessionIssuer {
  @AutoinjectService('authn.session', SessionProvider)
  protected Store!: SessionProvider;

  @Autoinject(Container)
  protected Container!: IContainer;

  @Config('authn.session.pendingTtlSeconds')
  protected PendingTtlSeconds!: number;

  @Config('authn.session.touchThresholdSeconds')
  protected TouchThresholdSeconds!: number;

  /** The strategy the store renews with, so restore can tell whether a touch would move the expiry. */
  @AutoinjectService('authn.session.expiration', SessionExpirationProvider)
  protected Expiration: SessionExpirationProvider | undefined;

  public async checkConfiguration(booting: { get<T>(path: string | string[]): T }): Promise<void> {
    await this.Store.checkConfiguration?.(booting);
  }

  public async issue(identity: IdentityRef, facts: AuthnFacts, opts?: { pending?: { steps: readonly string[] } }): Promise<SessionHandle> {
    const now = DateTime.now();
    const pending = opts?.pending !== undefined;
    const data = new Map<string, unknown>([
      [FACTS_KEY, toStored(facts)],
      [LAST_SEEN_KEY, now.toMillis()],
    ]);
    if (pending) {
      data.set(PENDING_KEY, { steps: [...opts!.pending!.steps] });
    }
    bindTenant(data);

    const rawId = randomBytes(16).toString('base64url');
    await this.Store.save(
      new UserSession({
        SessionId: storageKeyOf(rawId),
        Subject: ref(identity),
        Impersonator: facts.impersonator ? ref(facts.impersonator) : undefined,
        State: pending ? 'pending' : 'active',
        Creation: now,
        Expiration: pending ? now.plus({ seconds: this.PendingTtlSeconds }) : undefined,
        Data: data,
        ExternalKey: externalKeyOfStored(readStored(data.get(FACTS_KEY))),
        Tenant: tenantOfData(data),
      }),
    );
    return { id: rawId, state: pending ? 'pending' : 'active' };
  }

  /** `restore` without its side effects: checks the session but neither slides its idle deadline nor records lastSeenAt. */
  public peek(rawId: string): Promise<Session | null> {
    return peekingSessions(() => this.restore(rawId));
  }

  public restore(rawId: string): Promise<Session | null> {
    return Perf.measure('authn.session.restore', () => this.restoreTimed(rawId)) as Promise<Session | null>;
  }

  private async restoreTimed(rawId: string): Promise<Session | null> {
    const [ok] = _try_check_arg(_is_string(_non_empty(), _max_length(MAX_RAW_ID_LENGTH)))(rawId, 'rawId');
    if (!ok) {
      return null;
    }

    const session = await this.Store.restore(storageKeyOf(rawId));
    if (!session) {
      return null;
    }

    const stored = readStored(session.Data.get(FACTS_KEY));
    if (!stored) {
      return null;
    }

    if (session.State === 'active' && !PEEKING.getStore()) {
      await this.refresh(session);
    }
    // The store checked the row before the renewal; a renewal capped at Creation + maxLifetime can land in the past
    // (a lowered maxLifetime).
    if (this.Store.isExpired(session)) {
      await this.Store.delete(session.SessionId);
      return null;
    }

    return resolveSession(this.Container, {
      handle: { id: rawId, state: session.State },
      identity: ref(session.Subject),
      facts: this.factsOf(session, stored),
      data: this.publicData(session),
    });
  }

  public async rotate(h: SessionHandle): Promise<SessionHandle> {
    const session = await this.need(h);
    return this.moveTo(session, new Map(session.Data), {});
  }

  public async elevate(h: SessionHandle, facts: Partial<AuthnFacts>): Promise<SessionHandle> {
    const session = await this.need(h);
    if (session.State !== 'pending') {
      throw new InvalidOperation('Only a pending session can be elevated');
    }
    const stored = readStored(session.Data.get(FACTS_KEY));
    if (!stored) {
      throw new InvalidOperation('Unknown or expired session');
    }

    const data = new Map(session.Data);
    data.delete(PENDING_KEY);
    data.set(
      FACTS_KEY,
      toStored({
        method: facts.method ?? stored.method,
        strategy: facts.strategy ?? stored.strategy,
        assurance: 'aal2',
        mfa: facts.mfa ?? stored.mfa,
        authenticatedAt: facts.authenticatedAt ?? new Date(stored.authenticatedAt),
        ...(facts.mfaAt ? { mfaAt: facts.mfaAt } : {}),
        ...(stored.external ? { external: stored.external } : {}),
      }),
    );
    const bound = session.Data.get(TENANT_KEY);
    const ambient = ambientTenant();
    if (bound !== undefined && ambient !== undefined && ambient !== bound) {
      throw new InvalidOperation('Unknown or expired session');
    }
    // No expiration: the store gives the now-active session its initial one.
    return this.moveTo(session, data, { State: 'active', Expiration: undefined });
  }

  public async reissue(h: SessionHandle, change: SessionFactsChange): Promise<SessionHandle> {
    const session = await this.need(h);
    if (session.State !== 'active') {
      throw new InvalidOperation('Only an active session can be reissued');
    }
    const stored = readStored(session.Data.get(FACTS_KEY));
    if (!stored) {
      throw new InvalidOperation('Unknown or expired session');
    }

    const data = new Map(session.Data);
    data.set(FACTS_KEY, {
      ...stored,
      // Only a raise: a change can never lower the assurance of a live session.
      assurance: change.assurance === 'aal2' ? 'aal2' : stored.assurance,
      mfa: Array.isArray(change.mfa) ? [...change.mfa] : stored.mfa,
      authenticatedAt: change.authenticatedAt instanceof Date ? change.authenticatedAt.getTime() : stored.authenticatedAt,
      ...(change.mfaAt instanceof Date ? { mfaAt: change.mfaAt.getTime() } : {}),
    } satisfies StoredFacts);
    return this.moveTo(session, data, {});
  }

  public async set(h: SessionHandle, key: string, value: unknown): Promise<void> {
    _check_arg(_is_string(_custom((k: string) => !k.startsWith(RESERVED_PREFIX) && !REFUSED_KEYS.has(k), new InvalidArgument(`Session key ${String(key)} is reserved`, 'key'))))(key, 'key');
    const session = await this.need(h);
    session.Data.set(key, value);
    // touch is the store's update-only write, so a revocation since the read stays in force.
    await this.Store.touch(session, key);
    if (!(await this.Store.restore(session.SessionId))) {
      throw new InvalidOperation('Unknown or expired session');
    }
  }

  public async revoke(h: SessionHandle): Promise<boolean> {
    const key = keyOf(h);
    if (key === null) {
      return false;
    }
    return this.Store.delete(key);
  }

  public async revokeAll(subject: IdentityRef, opts?: { except?: SessionHandle; includeImpersonations?: boolean }): Promise<number> {
    return this.Store.deleteBySubject(ref(subject), {
      includeImpersonations: opts?.includeImpersonations === true,
      except: opts?.except ? (keyOf(opts.except) ?? undefined) : undefined,
    });
  }

  public async revokeHandle(subject: IdentityRef, handle: string): Promise<boolean> {
    if (!isValidField(sessionHandleField, handle)) {
      return false;
    }
    for (const session of await this.Store.listBySubject(ref(subject))) {
      if (refMatches(session.Subject, subject) && sessionHandleOf(session.SessionId) === handle) {
        await this.Store.delete(session.SessionId);
        return true;
      }
    }
    return false;
  }

  public async list(subject: IdentityRef, opts?: { current?: SessionHandle }): Promise<readonly { handle: string; createdAt: Date; lastSeenAt: Date; ip?: string; userAgent?: string; current?: boolean }[]> {
    const currentKey = opts?.current ? keyOf(opts.current) : null;
    const out: { handle: string; createdAt: Date; lastSeenAt: Date; ip?: string; userAgent?: string; current?: boolean }[] = [];
    for (const session of await this.Store.listBySubject(ref(subject))) {
      if (session.State !== 'active' || !refMatches(session.Subject, subject)) {
        continue;
      }
      const lastSeen = session.Data.get(LAST_SEEN_KEY);
      const ip = session.Data.get(SESSION_IP_KEY);
      const userAgent = session.Data.get(SESSION_USER_AGENT_KEY);
      out.push({
        handle: sessionHandleOf(session.SessionId),
        createdAt: session.Creation.toJSDate(),
        lastSeenAt: typeof lastSeen === 'number' ? new Date(lastSeen) : session.Creation.toJSDate(),
        ...(typeof ip === 'string' ? { ip } : {}),
        ...(typeof userAgent === 'string' ? { userAgent } : {}),
        ...(currentKey !== null && session.SessionId === currentKey ? { current: true } : {}),
      });
    }
    return out;
  }

  public async revokeByExternal(provider: string, sid: string): Promise<number> {
    if (!isExternalPart(provider) || !isExternalPart(sid)) {
      return 0;
    }
    return this.Store.deleteByExternalKey(externalKeyOf(provider, sid));
  }

  /** Ends every session bound to tenant `tenant` (a deleted tenant's); answers how many live ones it ended. */
  public async revokeTenant(tenant: string): Promise<number> {
    if (typeof tenant !== 'string' || !TENANT_ID.test(tenant)) {
      throw new InvalidArgument(`authn-session: ${JSON.stringify(tenant)} is not a tenant id; the sessions bound across all tenants are not revoked by tenant`);
    }
    return this.Store.deleteByTenant(tenant);
  }

  protected factsOf(session: ISession, stored: StoredFacts): AuthnFacts {
    const external = externalOf(stored.external);
    const tenant = session.Data.get(TENANT_KEY);
    return {
      method: stored.method,
      strategy: stored.strategy,
      assurance: stored.assurance,
      mfa: [...stored.mfa],
      authenticatedAt: new Date(stored.authenticatedAt),
      ...(typeof stored.mfaAt === 'number' ? { mfaAt: new Date(stored.mfaAt) } : {}),
      ...(session.Impersonator ? { impersonator: ref(session.Impersonator) as PrincipalRef } : {}),
      ...(external ? { external } : {}),
      sessionHandle: sessionHandleOf(session.SessionId),
      ...(typeof tenant === 'string' ? { tenant } : {}),
    };
  }

  protected publicData(session: ISession): ReadonlyMap<string, unknown> {
    const data = new Map<string, unknown>([...session.Data].filter(([k]) => !k.startsWith(RESERVED_PREFIX)));
    const steps = session.State === 'pending' ? pendingStepsOf(session.Data.get(PENDING_KEY)) : null;
    if (steps) {
      data.set(SESSION_PENDING_STEPS_KEY, steps);
    }
    return data;
  }

  /**
   * Slides the idle deadline and records lastSeenAt in one update-only write, made only once lastSeenAt is
   * touchThresholdSeconds old or the expiry would move by that much (or back at all), so most requests write nothing.
   */
  protected async refresh(session: ISession): Promise<void> {
    const now = Date.now();
    const threshold = this.touchThresholdMs();
    const lastSeen = session.Data.get(LAST_SEEN_KEY);
    const seenMoved = typeof lastSeen !== 'number' || now - lastSeen >= threshold;
    if (!seenMoved && !this.expiryMoves(session, threshold)) {
      return;
    }
    // Also when only the expiry moves: the changed entry tells parallel renewals that this one was written.
    session.Data.set(LAST_SEEN_KEY, now);
    try {
      await this.Store.touch(session, LAST_SEEN_KEY);
    } catch (err) {
      // The session is live and the next request renews it, so a lost renewal is no reason to fail this one.
      if (!(err instanceof SessionWriteConflict)) {
        throw err;
      }
    }
  }

  private touchThresholdMs(): number {
    return this.TouchThresholdSeconds * 1000;
  }

  /** Asks the configured strategy; an issuer built without one (by hand, in tests) writes as before. */
  private expiryMoves(session: ISession, thresholdMs: number): boolean {
    if (!this.Expiration) {
      return true;
    }
    const next = this.Expiration.renew(session);
    const current = session.Expiration;
    if (!next || !current) {
      return next !== current;
    }
    const delta = next.toMillis() - current.toMillis();
    // An expiry that moves back (a lowered maxLifetime) or turns unreadable (delta NaN) is written at once, so restore sees the row expire.
    return !(delta >= 0 && delta < thresholdMs);
  }

  protected async need(h: SessionHandle): Promise<ISession> {
    const key = keyOf(h);
    if (key === null) {
      throw new InvalidArgument('Malformed session handle', 'h');
    }
    const session = await this.Store.restore(key);
    if (!session) {
      throw new InvalidOperation('Unknown or expired session');
    }
    return session;
  }

  /**
   * Re-keys a row under a fresh id. The new row is saved first; if the old row
   * vanished meanwhile (logout, ban), the copy is dropped, so a revocation that
   * lands during a rotation is never undone. A revokeAll after the check also
   * reaches the copy, which already carries the subject. Only the move whose
   * delete removed the old row keeps its copy, so of parallel rotations or
   * elevations of one session exactly one succeeds.
   */
  protected async moveTo(session: ISession, data: Map<string, unknown>, over: Partial<ISession>): Promise<SessionHandle> {
    bindTenant(data);
    const rawId = randomBytes(16).toString('base64url');
    const moved = new UserSession({
      SessionId: storageKeyOf(rawId),
      Subject: session.Subject,
      Impersonator: session.Impersonator,
      State: session.State,
      Creation: session.Creation,
      Expiration: session.Expiration,
      Data: data,
      ExternalKey: externalKeyOfStored(readStored(data.get(FACTS_KEY))),
      Tenant: tenantOfData(data),
      ...over,
    });
    await this.Store.save(moved);
    // save gave it the initial expiration, capped at Creation + maxLifetime: a session already past that cap yields a
    // dead copy, so end both rows and refuse.
    if (this.Store.isExpired(moved)) {
      await this.Store.delete(moved.SessionId);
      await this.Store.delete(session.SessionId);
      throw new InvalidOperation('Unknown or expired session');
    }
    // restore first: a delete also reports an expired row that the store has not swept yet.
    if (!(await this.Store.restore(session.SessionId)) || !(await this.Store.delete(session.SessionId))) {
      await this.Store.delete(moved.SessionId);
      throw new InvalidOperation('Unknown or expired session');
    }
    return { id: rawId, state: moved.State };
  }
}
