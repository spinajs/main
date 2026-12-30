import * as chai from 'chai';
import 'mocha';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { DateTime } from 'luxon';
import { AsyncService, DI_DESCRIPTION_SYMBOL } from '@spinajs/di';
import type { IInjectDescriptor, IContainer } from '@spinajs/di';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { InvalidOperation } from '@spinajs/exceptions';

import { SessionExpirationProvider, SessionProvider } from '../src/contracts.js';
import type { ISession } from '../src/contracts.js';
import * as contracts from '../src/contracts.js';
import * as index from '../src/index.js';
import { UNREADABLE_INSTANTS } from './support.js';

const expect = chai.expect;

// Strict identity: readonly, optionality and union members must all match.
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <A, B>(ok: Equals<A, B>): Equals<A, B> => ok;

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_FILE = join(PKG_ROOT, 'src', 'contracts.ts');
const KEY = 'authn.session.expiration';

const alice: IdentityRef = { type: 'user', id: 'alice' };
const bob: IdentityRef = { type: 'user', id: 'bob' };

class FixedExpiration extends SessionExpirationProvider {
  initial(s: ISession): DateTime | undefined {
    return s.Creation.plus({ minutes: 30 });
  }
  renew(_s: ISession): DateTime | undefined {
    return DateTime.now().plus({ minutes: 30 });
  }
}

class ConstantExpiration extends SessionExpirationProvider {
  constructor(private readonly at: DateTime | undefined) {
    super();
  }
  initial(_s: ISession): DateTime | undefined {
    return this.at;
  }
  renew(_s: ISession): DateTime | undefined {
    return this.at;
  }
}

const sameSubject = (a: IdentityRef | undefined, b: IdentityRef) => !!a && a.type === b.type && a.id === b.id;

// Enough of a store to show the 3.0 members can be implemented as documented.
class MemoryStore extends SessionProvider {
  private rows = new Map<string, ISession>();
  constructor(expiration: SessionExpirationProvider = new FixedExpiration()) {
    super();
    this.Expiration = expiration;
  }
  async restore(sessionId: string): Promise<ISession | null> {
    const s = this.rows.get(sessionId);
    return s && !this.isExpired(s) ? s : null;
  }
  async save(session: ISession): Promise<void> {
    if (session.Expiration === undefined) this.applyInitialExpiration(session);
    this.rows.set(session.SessionId, session);
  }
  /** Runs after each read, so a test can write between the read and the write of touch. */
  between: (round: number) => void = () => undefined;
  rounds = 0;
  touch(session: ISession, only?: string): Promise<boolean> {
    this.rounds = 0;
    return this.renewStored(
      session,
      only,
      async () => {
        const row = this.rows.get(session.SessionId);
        this.rounds++;
        this.between(this.rounds);
        return row ? { row, session: row } : null;
      },
      async (stored, next) => {
        if (this.rows.get(session.SessionId) !== stored.row) return false;
        this.rows.set(session.SessionId, next);
        return true;
      },
    );
  }
  async delete(sessionId: string): Promise<boolean> {
    return this.rows.delete(sessionId);
  }
  async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    let n = 0;
    for (const s of [...this.rows.values()]) {
      if (s.SessionId === opts?.except) continue;
      if (sameSubject(s.Subject, subject) || (opts?.includeImpersonations && sameSubject(s.Impersonator, subject))) {
        this.rows.delete(s.SessionId);
        n++;
      }
    }
    return n;
  }
  async listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return [...this.rows.values()].filter((s) => !this.isExpired(s) && (sameSubject(s.Subject, subject) || (!!opts?.includeImpersonations && sameSubject(s.Impersonator, subject))));
  }
  async deleteByExternalKey(externalKey: string): Promise<number> {
    let n = 0;
    for (const s of [...this.rows.values()]) {
      if (s.ExternalKey === externalKey && this.rows.delete(s.SessionId)) n++;
    }
    return n;
  }
  async truncate(): Promise<void> {
    this.rows.clear();
  }
  initial(s: ISession): void {
    this.applyInitialExpiration(s);
  }
  renewed(s: ISession): void {
    this.applyRenewedExpiration(s);
  }
  expired(s: ISession): boolean {
    return this.isExpired(s);
  }
}

const session = (id: string, over: Partial<ISession> = {}): ISession => ({ SessionId: id, Subject: alice, State: 'active', Creation: DateTime.now(), Data: new Map(), ...over });

interface MemberShape {
  name: string;
  modifiers: string[];
  params: string[] | null;
  decorators: string[];
}

function sourceFile() {
  return ts.createSourceFile(SRC_FILE, readFileSync(SRC_FILE, 'utf8'), ts.ScriptTarget.Latest, true);
}

function classMembers(): Record<string, { base: string | null; typeParams: string[]; members: MemberShape[] }> {
  const sf = sourceFile();
  const out: Record<string, { base: string | null; typeParams: string[]; members: MemberShape[] }> = {};
  sf.forEachChild((n) => {
    if (!ts.isClassDeclaration(n) || !n.name) return;
    const heritage = n.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword);
    out[n.name.text] = {
      base: heritage ? heritage.types[0].expression.getText(sf) : null,
      typeParams: (n.typeParameters ?? []).map((t) => t.getText(sf)),
      members: n.members.map((m) => ({
        name: m.name ? m.name.getText(sf) : '',
        modifiers: (ts.canHaveModifiers(m) ? ts.getModifiers(m) ?? [] : []).map((x) => x.getText(sf)),
        params: ts.isMethodDeclaration(m) ? m.parameters.map((p) => p.name.getText(sf)) : null,
        decorators: (ts.canHaveDecorators(m) ? ts.getDecorators(m) ?? [] : []).map((d) => d.getText(sf)),
      })),
    };
  });
  return out;
}

function docOf(cls: string, member: string): string {
  const sf = sourceFile();
  let doc = '';
  sf.forEachChild((n) => {
    if (!ts.isClassDeclaration(n) || n.name?.text !== cls) return;
    const m = n.members.find((x) => x.name?.getText(sf) === member);
    if (m)
      doc = ts
        .getJSDocCommentsAndTags(m)
        .map((d) => d.getText(sf))
        .join(' ');
  });
  return doc;
}

function interfaceDocs(name: string): Record<string, string> {
  const sf = sourceFile();
  const out: Record<string, string> = {};
  sf.forEachChild((n) => {
    if (!ts.isInterfaceDeclaration(n) || n.name.text !== name) return;
    for (const m of n.members)
      out[m.name!.getText(sf)] = ts
        .getJSDocCommentsAndTags(m)
        .map((d) => d.getText(sf))
        .join(' ');
  });
  return out;
}

const SNAPSHOT = `(di) => {
  const root = di.DI.RootContainer;
  const registry = root.Registry.registry;
  const cache = root.Cache.cache;
  if (!(registry instanceof Map) || !(cache instanceof Map)) throw new Error('DI internals changed: registry or cache is not a Map');
  const name = (x) => (typeof x === 'function' ? x.name : x && x.constructor ? x.constructor.name : typeof x);
  return {
    registry: [...registry].map(([k, v]) => [k, v.map(name)]),
    cache: [...cache].map(([k, v]) => [k, v.map(name)]),
    events: root.eventNames().map(String),
  };
}`;

const EXERCISE = `(di, m) => {
  const meta = (c) => {
    const d = Reflect.getOwnMetadata(di.DI_DESCRIPTION_SYMBOL, c);
    return d ? d.inject.map((i) => ({ autoinject: i.autoinject, key: String(i.autoinjectKey), inject: i.inject && i.inject.name, data: i.data })) : null;
  };
  return {
    keys: Object.keys(m).sort(),
    provider: meta(m.SessionProvider),
    expiration: meta(m.SessionExpirationProvider),
    asyncService: Object.getPrototypeOf(m.SessionProvider) === di.AsyncService,
  };
}`;

interface Probe {
  before: unknown;
  after: unknown;
  exercise: { keys: string[]; provider: unknown; expiration: unknown; asyncService: boolean };
}

function probe(inputType: 'module' | 'commonjs', body: string): Probe {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, [`--input-type=${inputType}`, '-e', body], { cwd: PKG_ROOT, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`child node (${inputType}) exited with ${r.status}:\n${r.stderr}`);
  const lines = r.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]) as Probe;
}

const EXPECTED_META = [{ autoinject: true, key: 'Expiration', inject: 'SessionExpirationProvider', data: KEY }];

/** The package's public runtime surface; contracts plus the session building blocks. */
const PUBLIC_EXPORTS = [
  'AUTHN_SESSION_CONFIGURATION_SCHEMA',
  'AbsoluteExpiration',
  'DefaultSessionIssuer',
  'MemorySessionStore',
  'PUBLIC_DEFAULT_COOKIE_SECRET',
  'SESSION_COOKIE_BASE_NAME',
  'SESSION_IP_KEY',
  'SESSION_PENDING_STEPS_KEY',
  'SESSION_USER_AGENT_KEY',
  'SessionExpirationProvider',
  'SessionProvider',
  'SlidingCappedExpiration',
  'SlidingExpiration',
  'StoredSessionReader',
  'UserSession',
  'appEnvOf',
  'assertSessionCookieSecret',
  'belongsTo',
  'clearSessionCookie',
  'cookieMaxAge',
  'decodeSessionData',
  'encodeSessionData',
  'peekingSessions',
  'refFromKey',
  'refMatches',
  'sessionCookie',
  'sessionCookieName',
  'sessionCookieOptions',
  'sessionCookieSameSite',
  'sessionHandleOf',
  'storageKeyOf',
];

/** What loading the package may add to the root registry: the issuer, the store and the strategies under their types, and the reader of stored sessions. */
const EXPECTED_REGISTRATIONS: Record<string, string[]> = {
  SessionProvider: ['MemorySessionStore'],
  SessionIssuer: ['DefaultSessionIssuer'],
  DefaultSessionIssuer: ['DefaultSessionIssuer'],
  MemorySessionStore: ['MemorySessionStore'],
  SessionExpirationProvider: ['AbsoluteExpiration', 'SlidingExpiration', 'SlidingCappedExpiration'],
  AbsoluteExpiration: ['AbsoluteExpiration'],
  SlidingExpiration: ['SlidingExpiration'],
  SlidingCappedExpiration: ['SlidingCappedExpiration'],
  StoredSessionReader: ['StoredSessionReader'],
};

type Entries = [string, string[]][];
type Snapshot = { registry: Entries; cache: Entries; events: string[] };

/** Entries the import added: new keys, or the values appended to an existing key. */
function delta(before: Entries, after: Entries): Record<string, string[]> {
  const was = new Map(before);
  const out: Record<string, string[]> = {};
  for (const [k, v] of after) {
    const prev = was.get(k) ?? [];
    if (JSON.stringify(prev) !== JSON.stringify(v)) out[k] = v.slice(prev.length);
  }
  return out;
}

describe('@spinajs/authn-session contracts', function () {
  this.timeout(60000);

  describe('runtime', () => {
    it('contracts.ts exports the two classes and the package index re-exports them', () => {
      expect(Object.keys(contracts).sort()).to.deep.eq(['SessionExpirationProvider', 'SessionProvider']);
      expect(index.SessionProvider).to.eq(SessionProvider);
      expect(index.SessionExpirationProvider).to.eq(SessionExpirationProvider);
      expect(Object.keys(index).sort()).to.deep.eq(PUBLIC_EXPORTS);
      expect(Object.getPrototypeOf(SessionProvider)).to.eq(AsyncService);
      expect(Object.getPrototypeOf(SessionExpirationProvider)).to.eq(Function.prototype);
    });

    it('a store can implement the 3.0 members', async () => {
      const store = new MemoryStore();
      await store.save(session('h1'));
      await store.save(session('h2'));
      await store.save(session('h3', { Subject: bob, Impersonator: alice }));
      await store.save(session('h4', { Subject: bob }));
      expect((await store.listBySubject(alice)).map((s) => s.SessionId)).to.deep.eq(['h1', 'h2']);
      expect((await store.listBySubject(alice, { includeImpersonations: true })).map((s) => s.SessionId)).to.deep.eq(['h1', 'h2', 'h3']);
      expect(await store.deleteBySubject(alice, { except: 'h1' })).to.eq(1);
      expect(await store.restore('h3')).to.not.eq(null);
      expect(await store.deleteBySubject(alice, { except: 'h1', includeImpersonations: true })).to.eq(1);
      expect(await store.restore('h3')).to.eq(null);
      expect(await store.restore('h1')).to.not.eq(null);
      expect(await store.restore('h4')).to.not.eq(null);
      await store.truncate();
      expect(await store.restore('h1')).to.eq(null);
    });
  });

  describe('renewStored', () => {
    const LATER = DateTime.fromMillis(Date.now() + 3_600_000);
    const put = (store: MemoryStore, over: Partial<ISession>) => store.save(session('h1', { Expiration: LATER, ...over }));
    const entries = async (store: MemoryStore) => Object.fromEntries((await store.restore('h1'))?.Data ?? []);
    const data = (o: Record<string, unknown>) => new Map(Object.entries(o));
    const view = (o: Record<string, unknown>) => session('h1', { Expiration: LATER, Data: data(o) });

    it('a lost write reads again and keeps the entries stored meanwhile', async () => {
      const store = new MemoryStore();
      await put(store, { Data: data({ cart: 1 }) });
      store.between = (round) => void (round < 3 && put(store, { Data: data({ cart: 2, n: round }) }));
      expect(await store.touch(view({ cart: 1, theme: 'dark' }), 'theme')).to.eq(true);
      expect(store.rounds).to.eq(3);
      expect(await entries(store)).to.deep.eq({ cart: 2, n: 2, theme: 'dark' });
    });

    it('ends without a write once somebody else wrote the same entry', async () => {
      const store = new MemoryStore();
      const at = DateTime.now();
      await put(store, { Data: data({ seen: at }) });
      const caller = view({ seen: 'mine' });
      // The same instant as another object is no change; another value is one.
      const renewed = LATER.plus({ minutes: 1 });
      store.between = (round) => void put(store, { Expiration: renewed, Data: data({ seen: round === 1 ? DateTime.fromMillis(at.toMillis(), { zone: at.zone }) : 'theirs' }) });
      expect(await store.touch(caller, 'seen')).to.eq(false);
      expect(store.rounds).to.eq(3);
      expect(await entries(store)).to.deep.eq({ seen: 'theirs' });
      expect(caller.Expiration, 'the view takes the end the other write stored').to.eq(renewed);
    });

    it('writes nothing when the row is deleted, ends or changes its State between two rounds', async () => {
      const changes: ((store: MemoryStore) => unknown)[] = [(s) => s.delete('h1'), (s) => put(s, { State: 'pending' }), (s) => put(s, { Expiration: DateTime.fromMillis(1) })];
      for (const change of changes) {
        const store = new MemoryStore();
        await put(store, {});
        store.between = (round) => void (round === 1 ? put(store, { Data: data({ n: 1 }) }) : round === 2 && change(store));
        expect(await store.touch(view({ theme: 'dark' }), 'theme')).to.eq(false);
        expect(store.rounds).to.eq(3);
        expect(await entries(store)).to.not.have.property('theme');
      }
    });

    it('throws after ten lost writes, so a caller never takes a lost value for a stored one', async () => {
      const store = new MemoryStore();
      await put(store, {});
      store.between = (round) => void put(store, { Data: data({ n: round }) });
      let err: unknown;
      await store.touch(view({ theme: 'dark' }), 'theme').catch((e: unknown) => (err = e));
      expect(err).to.be.instanceOf(Error).with.property('message').that.contains('10 times');
      expect(store.rounds).to.eq(10);
    });
  });

  describe('expiration helpers', () => {
    it('an active session gets its initial and renewed expiration from the strategy', () => {
      const store = new MemoryStore();
      const s = session('h1', { Creation: DateTime.fromMillis(0) });
      store.initial(s);
      expect(s.Expiration!.toMillis()).to.eq(30 * 60 * 1000);
      store.renewed(s);
      expect(s.Expiration!.toMillis()).to.be.greaterThan(Date.now());
    });

    it('a pending session is never extended (A09)', async () => {
      const store = new MemoryStore();
      const until = DateTime.now().plus({ seconds: 300 });
      const s = session('p1', { State: 'pending', Expiration: until });
      store.renewed(s);
      expect(s.Expiration).to.eq(until);
      await store.save(s);
      expect(await store.touch(s)).to.eq(false);
      expect(s.Expiration).to.eq(until);
    });

    it('a renewal never gives a pending view without an expiration the active TTL (A09)', () => {
      const store = new MemoryStore();
      const s = session('p3', { State: 'pending' });
      store.renewed(s);
      expect(s.Expiration).to.eq(undefined);
    });

    it('a pending session without its own expiration is refused, not given the active TTL', async () => {
      const store = new MemoryStore();
      expect(() => store.initial(session('p1', { State: 'pending' }))).to.throw(/pendingTtlSeconds/);
      let err: unknown;
      await store.save(session('p2', { State: 'pending' })).catch((e) => (err = e));
      expect(err).to.be.instanceOf(InvalidOperation);
      expect(await store.restore('p2')).to.eq(null);
    });

    it('an expired row counts as absent; no expiration never expires', async () => {
      const store = new MemoryStore();
      expect(store.expired(session('a', { Expiration: DateTime.now().minus({ seconds: 1 }) }))).to.eq(true);
      expect(store.expired(session('b', { Expiration: DateTime.now().plus({ minutes: 1 }) }))).to.eq(false);
      expect(store.expired(session('c'))).to.eq(false);
      await store.save(session('d', { Expiration: DateTime.now().minus({ seconds: 1 }) }));
      expect(await store.restore('d')).to.eq(null);
    });

    it('isExpired: a pending session without Expiration is expired; an active one is not', () => {
      const store = new MemoryStore();
      expect(store.expired(session('p1', { State: 'pending' })), 'one MFA code would turn it into an aal2 session at any later time').to.eq(true);
      expect(store.expired(session('p2', { State: 'pending', Expiration: DateTime.now().plus({ minutes: 5 }) }))).to.eq(false);
      expect(store.expired(session('a1')), 'a never-expiring active session stays live').to.eq(false);
      expect(store.expired(Object.assign(session('p3', { State: 'pending' }), { Expiration: null })), 'a literal null from untyped store code').to.eq(true);
      expect(store.expired(Object.assign(session('a2'), { Expiration: null })), 'an active session with null stays live').to.eq(false);
    });

    it('an expiration that is not a valid instant counts as passed; only an absent one never expires', () => {
      const store = new MemoryStore();
      for (const [label, at] of UNREADABLE_INSTANTS) {
        expect(at.isValid, `${label} is invalid`).to.eq(false);
        expect(store.expired(session('u', { Expiration: at })), label).to.eq(true);
      }
      expect(store.expired(session('far', { Expiration: DateTime.fromISO('9999-12-31T23:59:59Z') }))).to.eq(false);
      expect(store.expired(session('none', { Expiration: undefined }))).to.eq(false);
    });

    it('a session whose Creation is not a valid instant counts as expired, whatever its Expiration', () => {
      const store = new MemoryStore();
      const future = DateTime.now().plus({ hours: 1 });
      for (const [label, at] of UNREADABLE_INSTANTS) {
        expect(store.expired(session('u', { Creation: at, Expiration: future })), `${label}, future Expiration`).to.eq(true);
        expect(store.expired(session('u', { Creation: at })), `${label}, no Expiration`).to.eq(true);
      }
      // The db store's ORM hands an unreadable CreatedAt over as null.
      expect(store.expired(Object.assign(session('n', { Expiration: future }), { Creation: null })), 'null Creation').to.eq(true);
      expect(store.expired(session('ok', { Expiration: future }))).to.eq(false);
    });

    it('a Creation in the future (clock skew, a shifted zone) is a readable instant and does not expire the session', () => {
      const store = new MemoryStore();
      const ahead = DateTime.now().plus({ hours: 5 });
      expect(store.expired(session('ahead', { Creation: ahead })), 'no Expiration').to.eq(false);
      expect(store.expired(session('ahead', { Creation: ahead, Expiration: DateTime.now().plus({ minutes: 30 }) })), 'future Expiration').to.eq(false);
      expect(store.expired(session('epoch', { Creation: DateTime.fromMillis(0) })), 'the epoch is a readable Creation').to.eq(false);
    });

    it('a strategy result that is not a valid instant is stored as the epoch, a valid past instant; an absent one stays absent', () => {
      for (const [label, at] of UNREADABLE_INSTANTS) {
        const store = new MemoryStore(new ConstantExpiration(at));
        const s = session('u');
        store.initial(s);
        expect(s.Expiration?.isValid, `${label}: initial is valid`).to.eq(true);
        expect(s.Expiration?.toMillis(), `${label}: initial`).to.eq(0);
        s.Expiration = DateTime.now().plus({ hours: 1 });
        store.renewed(s);
        expect(s.Expiration?.isValid, `${label}: renewed is valid`).to.eq(true);
        expect(s.Expiration?.toMillis(), `${label}: renewed`).to.eq(0);
        expect(store.expired(s), label).to.eq(true);
      }

      const never = new MemoryStore(new ConstantExpiration(undefined));
      const s = session('never');
      never.initial(s);
      expect(s.Expiration).to.eq(undefined);
      never.renewed(s);
      expect(s.Expiration).to.eq(undefined);
      expect(never.expired(s)).to.eq(false);
    });

    it('a session whose Creation is not a valid instant gets the epoch as its expiry, also from a strategy that means never', () => {
      for (const [label, at] of UNREADABLE_INSTANTS) {
        const store = new MemoryStore(new ConstantExpiration(undefined));
        const s = session('u', { Creation: at });
        store.initial(s);
        expect(s.Expiration?.toMillis(), `${label}: initial`).to.eq(0);
        s.Expiration = DateTime.now().plus({ hours: 1 });
        store.renewed(s);
        expect(s.Expiration?.toMillis(), `${label}: renewed`).to.eq(0);
      }
    });
  });

  describe('source shape', () => {
    it('holds SessionExpirationProvider and SessionProvider with the 3.0 members', () => {
      const c = classMembers();
      expect(Object.keys(c)).to.deep.eq(['SessionExpirationProvider', 'SessionProvider']);
      expect(c.SessionExpirationProvider.base).to.eq(null);
      expect(c.SessionExpirationProvider.typeParams).to.deep.eq([]);
      expect(c.SessionExpirationProvider.members).to.deep.eq([
        { name: 'initial', modifiers: ['public', 'abstract'], params: ['session'], decorators: [] },
        { name: 'renew', modifiers: ['public', 'abstract'], params: ['session'], decorators: [] },
      ]);
      expect(c.SessionProvider.base).to.eq('AsyncService');
      expect(c.SessionProvider.typeParams).to.deep.eq(['T extends ISession = ISession']);
      expect(c.SessionProvider.members).to.deep.eq([
        { name: 'Expiration', modifiers: ['protected'], params: null, decorators: [`@AutoinjectService('${KEY}', SessionExpirationProvider)`] },
        { name: 'restore', modifiers: ['public', 'abstract'], params: ['sessionId'], decorators: [] },
        { name: 'save', modifiers: ['public', 'abstract'], params: ['session'], decorators: [] },
        { name: 'touch', modifiers: ['public', 'abstract'], params: ['session', 'only'], decorators: [] },
        { name: 'delete', modifiers: ['public', 'abstract'], params: ['sessionId'], decorators: [] },
        { name: 'deleteBySubject', modifiers: ['public', 'abstract'], params: ['subject', 'opts'], decorators: [] },
        { name: 'listBySubject', modifiers: ['public', 'abstract'], params: ['subject', 'opts'], decorators: [] },
        { name: 'deleteByExternalKey', modifiers: ['public', 'abstract'], params: ['externalKey'], decorators: [] },
        { name: 'deleteByTenant', modifiers: ['public'], params: ['_tenant'], decorators: [] },
        { name: 'truncate', modifiers: ['public', 'abstract'], params: [], decorators: [] },
        { name: 'checkConfiguration', modifiers: ['public'], params: ['booting'], decorators: [] },
        { name: 'applyInitialExpiration', modifiers: ['protected'], params: ['s'], decorators: [] },
        { name: 'applyRenewedExpiration', modifiers: ['protected'], params: ['s'], decorators: [] },
        { name: 'renewalOf', modifiers: ['protected'], params: ['stored', 'view', 'only'], decorators: [] },
        { name: 'renewStored', modifiers: ['protected', 'async'], params: ['view', 'only', 'read', 'write'], decorators: [] },
        { name: 'isExpired', modifiers: ['public'], params: ['s'], decorators: [] },
      ]);
    });

    it('reads the 3.0 config key only', () => {
      const text = readFileSync(SRC_FILE, 'utf8');
      expect(text).to.contain(`'${KEY}'`);
      expect(text).to.not.contain('rbac.');
    });

    it('imports only what the package may depend on', () => {
      const specs = ts.preProcessFile(readFileSync(SRC_FILE, 'utf8'), true, true).importedFiles.map((f) => f.fileName);
      expect([...specs].sort()).to.deep.eq(['./register-schema.js', '@spinajs/authn/contracts', '@spinajs/configuration', '@spinajs/di', '@spinajs/exceptions', '@spinajs/util', 'luxon']);
    });

    it('docs carry the rules a reader needs', () => {
      const i = interfaceDocs('ISession');
      expect(i.SessionId).to.contain('sha256');
      expect(i.Subject).to.contain('impersonat');
      expect(i.Impersonator).to.contain('SR-06');
      expect(i.State).to.contain('pendingTtlSeconds');
      expect(docOf('SessionProvider', 'restore')).to.contain('absent');
      expect(docOf('SessionProvider', 'save')).to.contain('verbatim');
      expect(docOf('SessionProvider', 'touch')).to.contain('pending');
      expect(docOf('SessionProvider', 'touch')).to.contain('only');
      expect(docOf('SessionProvider', 'deleteByExternalKey')).to.contain('InvalidArgument');
      expect(docOf('SessionProvider', 'deleteBySubject')).to.contain('impersonator');
      expect(docOf('SessionProvider', 'deleteBySubject')).to.contain('storage key');
      expect(docOf('SessionProvider', 'listBySubject')).to.contain('expired');
    });
  });

  describe('types', () => {
    it('ISession is the 3.0 shape', () => {
      type State = 'pending' | 'active';
      same<ISession, { SessionId: string; Subject: IdentityRef; Impersonator?: IdentityRef; State: State; Creation: DateTime; Expiration?: DateTime; Data: Map<string, unknown>; ExternalKey?: string; Tenant?: string }>(true);
      // @ts-expect-error Subject is required
      const noSubject: ISession = { SessionId: 'h', State: 'active', Creation: DateTime.now(), Data: new Map() };
      // @ts-expect-error State is only pending or active
      const revoked: ISession = { SessionId: 'h', Subject: alice, State: 'revoked', Creation: DateTime.now(), Data: new Map() };
      expect([noSubject, revoked]).to.have.length(2);
    });

    it('SessionProvider members have the 3.0 types', () => {
      same<Parameters<SessionProvider['restore']>, [string]>(true);
      same<ReturnType<SessionProvider['restore']>, Promise<ISession | null>>(true);
      same<Parameters<SessionProvider['save']>, [ISession]>(true);
      same<ReturnType<SessionProvider['save']>, Promise<void>>(true);
      same<Parameters<SessionProvider['touch']>, [session: ISession, only?: string]>(true);
      same<ReturnType<SessionProvider['touch']>, Promise<boolean>>(true);
      same<Parameters<SessionProvider['delete']>, [string]>(true);
      same<ReturnType<SessionProvider['delete']>, Promise<boolean>>(true);
      same<Parameters<SessionProvider['deleteBySubject']>, [IdentityRef, { includeImpersonations?: boolean; except?: string }?]>(true);
      same<ReturnType<SessionProvider['deleteBySubject']>, Promise<number>>(true);
      same<Parameters<SessionProvider['listBySubject']>, [IdentityRef, { includeImpersonations?: boolean }?]>(true);
      same<ReturnType<SessionProvider['listBySubject']>, Promise<ISession[]>>(true);
      same<Parameters<SessionProvider['truncate']>, []>(true);
      same<ReturnType<SessionProvider['truncate']>, Promise<void>>(true);
      same<Parameters<SessionExpirationProvider['initial']>, [ISession]>(true);
      same<ReturnType<SessionExpirationProvider['initial']>, DateTime | undefined>(true);
      same<Parameters<SessionExpirationProvider['renew']>, [ISession]>(true);
      same<ReturnType<SessionExpirationProvider['renew']>, DateTime | undefined>(true);
    });

    it('the row type parameter flows into restore and listBySubject', () => {
      interface Tagged extends ISession {
        Tag: string;
      }
      same<ReturnType<SessionProvider<Tagged>['restore']>, Promise<Tagged | null>>(true);
      same<ReturnType<SessionProvider<Tagged>['listBySubject']>, Promise<Tagged[]>>(true);
    });

    it('wrong shapes do not compile', () => {
      // @ts-expect-error abstract
      const a = () => new SessionExpirationProvider();
      class VoidDelete extends SessionProvider {
        async restore(): Promise<ISession | null> {
          return null;
        }
        async save(): Promise<void> {}
        async touch(): Promise<boolean> {
          return false;
        }
        // @ts-expect-error delete resolves to whether this call removed the row
        async delete(): Promise<void> {}
        // @ts-expect-error deleteBySubject resolves to the count
        async deleteBySubject(): Promise<void> {}
        async listBySubject(): Promise<ISession[]> {
          return [];
        }
        async deleteByExternalKey(): Promise<number> {
          return 0;
        }
        async truncate(): Promise<void> {}
      }
      const p = new MemoryStore();
      // @ts-expect-error except is a storage key, not a handle
      const b = () => p.deleteBySubject(alice, { except: { id: 'raw', state: 'active' } });
      expect([a, b, VoidDelete]).to.have.length(3);
    });
  });

  describe('DI', () => {
    it('@AutoinjectService only records metadata for authn.session.expiration', () => {
      const meta = Reflect.getOwnMetadata(DI_DESCRIPTION_SYMBOL, SessionProvider) as IInjectDescriptor<unknown>;
      expect(meta.inject.map((i) => ({ autoinject: i.autoinject, key: String(i.autoinjectKey), inject: (i.inject as { name: string }).name, data: i.data }))).to.deep.eq(EXPECTED_META);
      expect(meta.inject[0].inject).to.eq(SessionExpirationProvider);
      expect(Reflect.getOwnMetadata(DI_DESCRIPTION_SYMBOL, SessionExpirationProvider)).to.eq(undefined);
    });

    it('the configured service name is read from authn.session.expiration', () => {
      const meta = Reflect.getOwnMetadata(DI_DESCRIPTION_SYMBOL, SessionProvider) as IInjectDescriptor<unknown>;
      const cfg = { [KEY]: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 } } as Record<string, unknown>;
      // What the owner lookup of AutoinjectService reads: a container that owns a resolved Configuration.
      const container = { Registry: { ownsRegistration: () => true }, getRegisteredTypes: () => [], get: () => ({ get: (path: string) => cfg[path] }) } as unknown as IContainer;
      expect(meta.inject[0].serviceFunc!(KEY, container)).to.deep.eq({ service: 'SlidingCappedExpiration', options: cfg[KEY] });
    });

    describe('loading the built package registers only the issuer, the memory store, the expiration strategies and the stored session reader', () => {
      let esm: Probe;

      before(() => {
        const built = join(PKG_ROOT, 'lib', 'index.js');
        if (!existsSync(built)) throw new Error(`${built} is missing; run the authn-session pretest`);
        esm = probe(
          'module',
          `const snapshot = ${SNAPSHOT};
           const exercise = ${EXERCISE};
           const di = await import('@spinajs/di');
           await import('@spinajs/configuration');
           await import('@spinajs/authn/contracts');
           await import('luxon');
           const before = snapshot(di);
           const m = await import('@spinajs/authn-session');
           const after = snapshot(di);
           console.log(JSON.stringify({ before, after, exercise: exercise(di, m) }));`,
        );
      });

      const expectOnlyOwnRegistrations = (p: Probe) => {
        const before = p.before as Snapshot;
        const after = p.after as Snapshot;
        expect(delta(before.registry, after.registry)).to.deep.eq(EXPECTED_REGISTRATIONS);
        // @Config values and the authn schemas are registered values now, not cache entries.
        expect(delta(before.cache, after.cache)).to.deep.eq({});
        expect(after.events).to.deep.eq(before.events);
      };

      it('ESM', () => {
        expectOnlyOwnRegistrations(esm);
        expect(esm.exercise).to.deep.eq({ keys: PUBLIC_EXPORTS, provider: EXPECTED_META, expiration: null, asyncService: true });
      });
    });
  });
});
