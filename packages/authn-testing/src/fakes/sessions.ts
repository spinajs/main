import { randomToken, sha256 } from '@spinajs/util/crypto';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { Session, SessionIssuer, SessionKeys, sameRef } from '@spinajs/authn/contracts';
import type { AuthnFacts, IdentityRef, ListedSession, PrincipalRef, SessionFactsChange, SessionHandle, SessionIssueOptions } from '@spinajs/authn/contracts';
import type { SessionStoragePort } from '../harness/ports.js';

export interface MemorySessionOptions {
  readonly idleMinutes?: number;
  readonly absoluteMinutes?: number;
  readonly pendingTtlSeconds?: number;
  readonly container?: IContainer;
}

interface Row {
  subject: IdentityRef;
  impersonator?: PrincipalRef;
  state: 'pending' | 'active';
  facts: AuthnFacts;
  data: Map<string, unknown>;
  creation: number;
  lastSeen: number;
  expiresAt: number;
}

const RESERVED = new Set(['Subject', 'Impersonator', 'State', 'authn:facts']);
const handleOf = (rowKey: string) => sha256('authn-testing/handle\0' + rowKey);
const seal = (f: AuthnFacts): AuthnFacts => Object.freeze({ ...f, mfa: Object.freeze([...f.mfa]) });

export class MemorySessionIssuer extends SessionIssuer {
  readonly storage: SessionStoragePort;
  private readonly rows = new Map<string, Row>();
  private readonly idleMs: number;
  private readonly absoluteMs: number;
  private readonly pendingMs: number;
  private readonly container: IContainer;

  constructor(opts: MemorySessionOptions = {}) {
    super();
    this.idleMs = (opts.idleMinutes ?? 30) * 60_000;
    this.absoluteMs = (opts.absoluteMinutes ?? 480) * 60_000;
    this.pendingMs = (opts.pendingTtlSeconds ?? 300) * 1000;
    this.container = opts.container ?? DI.RootContainer;
    this.storage = {
      storedKeys: async () => [...this.rows.keys()],
    };
  }

  private newId(): string {
    return randomToken(16);
  }

  private alive(row: Row, now: number): boolean {
    return now < row.expiresAt && now < row.creation + this.absoluteMs;
  }

  /** Live row of a handle by raw id; expired rows are swept. */
  private find(h: SessionHandle): { key: string; row: Row } | null {
    const key = sha256(h.id);
    const row = this.rows.get(key);
    if (!row) {
      return null;
    }
    if (!this.alive(row, Date.now())) {
      this.rows.delete(key);
      return null;
    }
    return { key, row };
  }

  private need(h: SessionHandle): { key: string; row: Row } {
    const found = this.find(h);
    if (!found) {
      // The issuer contract's error: routes map it to the caller's session having ended.
      throw new InvalidOperation('unknown or expired session');
    }
    return found;
  }

  private place(row: Row): SessionHandle {
    const id = this.newId();
    const key = sha256(id);
    row.facts = seal({ ...row.facts, sessionHandle: handleOf(key) });
    this.rows.set(key, row);
    return { id, state: row.state };
  }

  async issue(identity: IdentityRef, facts: AuthnFacts, opts?: SessionIssueOptions): Promise<SessionHandle> {
    const now = Date.now();
    const pending = opts?.pending !== undefined;
    const { ip, userAgent } = opts?.client ?? {};
    const data = new Map<string, unknown>();
    if (ip) data.set(SessionKeys.Ip.name, ip);
    if (userAgent) data.set(SessionKeys.UserAgent.name, userAgent);
    return this.place({
      subject: identity,
      impersonator: facts.impersonator,
      state: pending ? 'pending' : 'active',
      facts,
      data,
      creation: now,
      lastSeen: now,
      expiresAt: now + (pending ? this.pendingMs : this.idleMs),
    });
  }

  async restore(rawId: string): Promise<Session | null> {
    return this.read(rawId, true);
  }

  async peek(rawId: string): Promise<Session | null> {
    return this.read(rawId, false);
  }

  private read(rawId: string, renew: boolean): Session | null {
    const key = sha256(rawId);
    const row = this.rows.get(key);
    if (!row) {
      return null;
    }
    const now = Date.now();
    if (!this.alive(row, now)) {
      this.rows.delete(key);
      return null;
    }
    if (renew && row.state === 'active') {
      row.lastSeen = now;
      row.expiresAt = Math.min(now + this.idleMs, row.creation + this.absoluteMs);
    }
    return this.container.resolve(Session, [{ handle: { id: rawId, state: row.state }, identity: row.subject, facts: row.facts, data: row.data }]);
  }

  async rotate(h: SessionHandle): Promise<SessionHandle> {
    const { key, row } = this.need(h);
    this.rows.delete(key);
    return this.place(row);
  }

  async elevate(h: SessionHandle, facts: Partial<AuthnFacts>): Promise<SessionHandle> {
    const { key, row } = this.need(h);
    if (row.state === 'active') {
      throw new Error('an active session cannot be elevated');
    }
    const now = Date.now();
    row.state = 'active';
    const { impersonator: _impersonator, sessionHandle: _handle, ...rest } = facts;
    row.facts = { ...row.facts, ...rest, assurance: 'aal2' };
    row.expiresAt = Math.min(now + this.idleMs, row.creation + this.absoluteMs);
    this.rows.delete(key);
    return this.place(row);
  }

  async reissue(h: SessionHandle, change: SessionFactsChange): Promise<SessionHandle> {
    const { key, row } = this.need(h);
    if (row.state !== 'active') {
      throw new Error('a pending session cannot be reissued');
    }
    row.facts = {
      ...row.facts,
      ...(change.assurance === 'aal2' ? { assurance: 'aal2' as const } : {}),
      ...(change.mfa ? { mfa: [...change.mfa] } : {}),
      ...(change.authenticatedAt ? { authenticatedAt: change.authenticatedAt } : {}),
      ...(change.mfaAt ? { mfaAt: change.mfaAt } : {}),
    };
    this.rows.delete(key);
    return this.place(row);
  }

  async set(h: SessionHandle, key: string, value: unknown): Promise<void> {
    if (RESERVED.has(key)) {
      throw new Error(`reserved session key: ${key}`);
    }
    this.need(h).row.data.set(key, value);
  }

  async revoke(h: SessionHandle): Promise<boolean> {
    return this.rows.delete(sha256(h.id));
  }

  async revokeAll(subject: IdentityRef, opts?: { except?: SessionHandle; includeImpersonations?: boolean }): Promise<number> {
    const exceptKey = opts?.except ? sha256(opts.except.id) : null;
    const now = Date.now();
    let count = 0;
    for (const [key, row] of [...this.rows]) {
      if (!this.alive(row, now)) {
        this.rows.delete(key);
        continue;
      }
      const owned = sameRef(row.subject, subject) || (opts?.includeImpersonations === true && row.impersonator !== undefined && sameRef(row.impersonator, subject));
      if (owned && key !== exceptKey) {
        this.rows.delete(key);
        count++;
      }
    }
    return count;
  }

  async revokeHandle(subject: IdentityRef, handle: string): Promise<boolean> {
    for (const [key, row] of this.rows) {
      if (handleOf(key) === handle && sameRef(row.subject, subject) && this.alive(row, Date.now())) {
        this.rows.delete(key);
        return true;
      }
    }
    return false;
  }

  async revokeByExternal(provider: string, sid: string): Promise<number> {
    const now = Date.now();
    let count = 0;
    for (const [key, row] of [...this.rows]) {
      if (row.facts.external?.provider === provider && row.facts.external.sid === sid) {
        this.rows.delete(key);
        if (this.alive(row, now)) {
          count++;
        }
      }
    }
    return count;
  }

  /** `issue` binds no session to a tenant here. */
  async revokeTenant(): Promise<number> {
    throw new NotSupported('MemorySessionIssuer binds no session to a tenant');
  }

  async list(subject: IdentityRef, opts?: { current?: SessionHandle }): Promise<readonly ListedSession[]> {
    const currentKey = opts?.current ? sha256(opts.current.id) : null;
    const now = Date.now();
    const out: ListedSession[] = [];
    for (const [key, row] of this.rows) {
      if (row.state === 'active' && sameRef(row.subject, subject) && this.alive(row, now)) {
        const ip = SessionKeys.Ip.decode(row.data.get(SessionKeys.Ip.name));
        const userAgent = SessionKeys.UserAgent.decode(row.data.get(SessionKeys.UserAgent.name));
        out.push({ handle: handleOf(key), createdAt: new Date(row.creation), lastSeenAt: new Date(row.lastSeen), ...(ip ? { ip } : {}), ...(userAgent ? { userAgent } : {}), ...(key === currentKey ? { current: true } : {}) });
      }
    }
    return out;
  }
}
