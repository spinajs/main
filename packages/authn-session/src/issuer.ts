import { AsyncLocalStorage } from 'node:async_hooks';
import { DateTime } from 'luxon';
import { _check_arg, _custom, _is_string, isThenable } from '@spinajs/util';
import { randomToken } from '@spinajs/util/crypto';
import { Autoinject, Container, DI, Injectable, PerChildInstance, getTypeName } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { AutoinjectService, Config } from '@spinajs/configuration';
import './register-schema.js';
import { Session, SessionIssuer, SessionKeys } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef, ListedSession, PrincipalRef, SessionFactsChange, SessionHandle, SessionInit } from '@spinajs/authn/contracts';
import { isValidField, sessionHandleField } from '@spinajs/authn/schemas';
import { SessionProvider, SessionWriteConflict } from './contracts.js';
import type { ISession } from './contracts.js';
import { UserSession } from './session.js';
import { refMatches } from './match.js';
import { checkedStorageKey, externalKeyOf, sessionHandleOf, storageKeyOf } from './session-ids.js';
import { FACTS_KEY, PENDING_KEY, externalKeyOfData, externalOf, isExternalPart, readFacts, readPendingSteps, toStored } from './stored-facts.js';
import type { StoredFacts } from './stored-facts.js';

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

const PEEKING = new AsyncLocalStorage<true>();

/**
 * Runs `fn` with every DefaultSessionIssuer.restore in it working as `peek`: a background re-check (a socket's
 * revalidation sweep) is no user activity, and code it calls, such as AuthnImpersonationService, restores again.
 */
export function peekingSessions<T>(fn: () => Promise<T>): Promise<T> {
  return PEEKING.run(true, fn);
}

const ref = (r: IdentityRef | PrincipalRef): IdentityRef => ({ type: r.type, id: r.id });

const unknownSession = () => new InvalidOperation('Unknown or expired session');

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

  private readonly HandedOut = new WeakSet<Session>();

  public async issue(identity: IdentityRef, facts: AuthnFacts, opts?: { pending?: { steps: readonly string[] } }): Promise<SessionHandle> {
    const now = DateTime.now();
    const pending = opts?.pending;
    const data = new Map<string, unknown>([
      [FACTS_KEY, toStored(facts)],
      [LAST_SEEN_KEY, now.toMillis()],
    ]);
    if (pending !== undefined) {
      data.set(PENDING_KEY, { steps: [...pending.steps] });
    }

    const { handle, row } = this.newRow(data, {
      Subject: ref(identity),
      Impersonator: facts.impersonator ? ref(facts.impersonator) : undefined,
      Creation: now,
      ...(pending !== undefined ? { State: 'pending', Expiration: now.plus({ seconds: this.PendingTtlSeconds }) } : {}),
    });
    await this.Store.save(row);
    return handle;
  }

  /** `restore` without its side effects: checks the session but neither slides its idle deadline nor records lastSeenAt. */
  public peek(rawId: string): Promise<Session | null> {
    return peekingSessions(() => this.restore(rawId));
  }

  public restore(rawId: string): Promise<Session | null> {
    return Perf.measure('authn.session.restore', () => this.restoreTimed(rawId)) as Promise<Session | null>;
  }

  private async restoreTimed(rawId: string): Promise<Session | null> {
    const key = checkedStorageKey(rawId);
    const session = key === null ? null : await this.Store.restore(key);
    const stored = session && readFacts(session.Data);
    if (!session || !stored) {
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

    return this.sessionOf({
      handle: { id: rawId, state: session.State },
      identity: ref(session.Subject),
      facts: this.factsOf(session, stored),
      data: this.publicData(session),
    });
  }

  public async rotate(h: SessionHandle): Promise<SessionHandle> {
    const { session } = await this.need(h);
    return this.moveTo(session, new Map(session.Data), {});
  }

  public async elevate(h: SessionHandle, facts: Partial<AuthnFacts>): Promise<SessionHandle> {
    const { session, stored } = await this.need(h);
    if (session.State !== 'pending') {
      throw new InvalidOperation('Only a pending session can be elevated');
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
      throw unknownSession();
    }
    // No expiration: the store gives the now-active session its initial one.
    return this.moveTo(session, data, { State: 'active', Expiration: undefined });
  }

  public async reissue(h: SessionHandle, change: SessionFactsChange): Promise<SessionHandle> {
    const { session, stored } = await this.need(h);
    if (session.State !== 'active') {
      throw new InvalidOperation('Only an active session can be reissued');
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
    const { session } = await this.need(h);
    session.Data.set(key, value);
    // touch is the store's update-only write, so a revocation since the read stays in force.
    await this.Store.touch(session, key);
    if (!(await this.Store.restore(session.SessionId))) {
      throw unknownSession();
    }
  }

  public async revoke(h: SessionHandle): Promise<boolean> {
    const key = checkedStorageKey(h?.id);
    return key !== null && this.Store.delete(key);
  }

  public async revokeAll(subject: IdentityRef, opts?: { except?: SessionHandle; includeImpersonations?: boolean }): Promise<number> {
    return this.Store.deleteBySubject(ref(subject), {
      includeImpersonations: opts?.includeImpersonations === true,
      except: checkedStorageKey(opts?.except?.id) ?? undefined,
    });
  }

  public async revokeHandle(subject: IdentityRef, handle: string): Promise<boolean> {
    if (!isValidField(sessionHandleField, handle)) {
      return false;
    }
    for (const session of await this.Store.listBySubject(ref(subject))) {
      if (refMatches(session.Subject, subject) && sessionHandleOf(session.SessionId) === handle) {
        return this.Store.delete(session.SessionId);
      }
    }
    return false;
  }

  public async list(subject: IdentityRef, opts?: { current?: SessionHandle }): Promise<readonly ListedSession[]> {
    const currentKey = checkedStorageKey(opts?.current?.id);
    const sessions = await this.Store.listBySubject(ref(subject));
    return sessions
      .filter((session) => session.State === 'active' && refMatches(session.Subject, subject))
      .map((session) => {
        const lastSeen = session.Data.get(LAST_SEEN_KEY);
        const ip = SessionKeys.Ip.decode(session.Data.get(SessionKeys.Ip.name));
        const userAgent = SessionKeys.UserAgent.decode(session.Data.get(SessionKeys.UserAgent.name));
        return {
          handle: sessionHandleOf(session.SessionId),
          createdAt: session.Creation.toJSDate(),
          lastSeenAt: typeof lastSeen === 'number' ? new Date(lastSeen) : session.Creation.toJSDate(),
          ...(ip !== undefined ? { ip } : {}),
          ...(userAgent !== undefined ? { userAgent } : {}),
          ...(session.SessionId === currentKey ? { current: true } : {}),
        };
      });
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

  /** An app may register its own class as Session; it must be @NewInstance() and must not depend on an AsyncService. */
  private sessionOf(init: SessionInit): Session {
    const session: unknown = this.Container.resolve(Session, [init]);
    if (!(session instanceof Session)) {
      // An AsyncService dependency makes the resolve return a Promise; nobody awaits it here.
      if (isThenable(session)) Promise.resolve(session).catch(() => undefined);
      throw new Error(`authn-session: the class registered as Session resolved to ${getTypeName(session as object)}, which is not a Session (an AsyncService dependency resolves to a Promise)`);
    }
    // A singleton registration hands back the session it built first, maybe for another issuer: its handle tells.
    if (this.HandedOut.has(session) || session.handle.id !== init.handle.id) {
      throw new Error(`authn-session: declare @NewInstance() on ${getTypeName(session)}; a shared instance would hand one session to every request`);
    }
    this.HandedOut.add(session);
    return session;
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
      ...(session.Impersonator ? { impersonator: ref(session.Impersonator) } : {}),
      ...(external ? { external } : {}),
      sessionHandle: sessionHandleOf(session.SessionId),
      ...(typeof tenant === 'string' ? { tenant } : {}),
    };
  }

  protected publicData(session: ISession): ReadonlyMap<string, unknown> {
    const data = new Map<string, unknown>([...session.Data].filter(([k]) => !k.startsWith(RESERVED_PREFIX)));
    const steps = session.State === 'pending' ? readPendingSteps(session.Data) : null;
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
    const threshold = this.TouchThresholdSeconds * 1000;
    const lastSeen = session.Data.get(LAST_SEEN_KEY);
    const seenMoved = typeof lastSeen !== 'number' || now - lastSeen >= threshold;
    if (!seenMoved && !this.Store.renewalMoves(session, threshold)) {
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

  /** The row of `h` and its facts. A row without readable facts signs nobody in, so it counts as unknown. */
  protected async need(h: SessionHandle): Promise<{ session: ISession; stored: StoredFacts }> {
    const key = checkedStorageKey(h?.id);
    if (key === null) {
      throw new InvalidArgument('Malformed session handle', 'h');
    }
    const session = await this.Store.restore(key);
    const stored = session && readFacts(session.Data);
    if (!session || !stored) {
      throw unknownSession();
    }
    return { session, stored };
  }

  /** A row of `data` under a fresh id, bound to the tenant scope of the call. */
  private newRow(data: Map<string, unknown>, fields: Partial<ISession>): { handle: SessionHandle; row: UserSession } {
    bindTenant(data);
    const id = randomToken(16);
    const row = new UserSession({ ...fields, SessionId: storageKeyOf(id), Data: data, ExternalKey: externalKeyOfData(data), Tenant: tenantOfData(data) });
    return { handle: { id, state: row.State }, row };
  }

  /**
   * Re-keys a row under a fresh id. The new row is saved first; if the old row
   * vanished meanwhile (logout, ban), the copy is dropped, so a revocation that
   * lands during a rotation is never undone. A revokeAll after the check also
   * reaches the copy, which already carries the subject. Only the move whose
   * delete removed the old row keeps its copy, so of parallel rotations or
   * elevations of one session exactly one succeeds.
   */
  protected async moveTo(session: ISession, data: Map<string, unknown>, over: Partial<Pick<ISession, 'State' | 'Expiration'>>): Promise<SessionHandle> {
    const { handle, row: moved } = this.newRow(data, { ...session, ...over });
    await this.Store.save(moved);
    // save gave it the initial expiration, capped at Creation + maxLifetime: a session already past that cap yields a
    // dead copy, so end both rows and refuse.
    if (this.Store.isExpired(moved)) {
      await this.Store.delete(moved.SessionId);
      await this.Store.delete(session.SessionId);
      throw unknownSession();
    }
    // restore first: a delete also reports an expired row that the store has not swept yet.
    if (!(await this.Store.restore(session.SessionId)) || !(await this.Store.delete(session.SessionId))) {
      await this.Store.delete(moved.SessionId);
      throw unknownSession();
    }
    return handle;
  }
}
