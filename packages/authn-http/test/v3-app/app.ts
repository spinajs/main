import express from 'express';
import cookieParser from 'cookie-parser';
import * as cs from 'cookie-signature';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, normalize, resolve } from 'node:path';
import { inspect } from 'node:util';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { ConfigLayers, LayeredConfigurationSource } from '@spinajs/configuration';
import { Controllers, HttpServer } from '@spinajs/http';
import { fsService } from '@spinajs/fs';
import { MemoryTarget } from '@spinajs/log';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { AuthenticationStrategy, AuthnEventListener, AuthnResponseExtension, AuthnThrottle, IdentityStore, ImpersonationGuard, MfaStep, PasswordCredentialStore, PrincipalFactory, RoleSource } from '@spinajs/authn/contracts';
import type { Ceiling, IdentityRef, Principal, SessionHandle } from '@spinajs/authn/contracts';
import type {} from '@spinajs/authn/hooks';
import { appEnvOf, sessionCookieName } from '@spinajs/authn-session';
import { ActionHook } from '@spinajs/hooks';
import { getOwnPath, isPlainObject } from '@spinajs/util';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import type { ISessionCookieConfig } from '@spinajs/authn-session';
import { CookieJar, FakeIdentityStore, FakeImpersonationGuard, FakeImpersonationStartHook, FakeMfaStep, FakeRoleSource, FakeStrategy, MemoryPasswordCredentialStore, RecordingEventListener, RecordingPrincipalFactory, RecordingThrottle, fakeHash, send, sessionCookieOf } from '@spinajs/authn-testing';
import type { HttpPort, HttpRequest, HttpResponse, SetCookie } from '@spinajs/authn-testing';

import { AUTHN_HTTP_RATE_LIMITS, AUTHN_HTTP_SESSION_RATE_LIMITS } from '../../src/rate-limit-config.js';
// Registers the authn layer on the root container.
import '../../src/v3/register.js';
import { dropOwnCompiledDirs } from '../token-db-common.js';
import { AUTHN_PROBE_PATH } from '../v3/probe.js';

/**
 * The account routes: the authn layer on the root container, the v3 controllers scanned, kit fakes for the ports that
 * users and authz supply. This mocha process loads neither the package barrel nor @spinajs/users, so authn-session's
 * MemorySessionStore is the only session store registered.
 */

// Without any app env every cookie gets the production flags. No file of this process needs one.
delete process.env.NODE_ENV;
delete process.env.APP_ENV;

// http.port is 0, so every start binds a free port and parallel runs never collide.
export function appPort(): number {
  const address = DI.get(HttpServer)?.Server?.address() as AddressInfo | null | undefined;
  if (!address) throw new Error('no http server started: call startApp() first');
  return address.port;
}

export const appOrigin = (): string => `http://127.0.0.1:${appPort()}`;
export const COOKIE_SECRET = 'v3-app-' + 'Zq8Lw2Rt'.repeat(6);

export const dir = (path: string) => resolve(normalize(join(process.cwd(), 'test', path)));

// Reading the config files of every package and compiling their schemas takes most of a boot; both stay the same while
// this process runs.
const configFiles = new Map<string, Promise<ConfigLayers>>();
let schemaValidator: unknown;

class V3AppConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    super.loadSources();
    for (const source of this.Sources as Partial<LayeredConfigurationSource>[]) {
      const read = source.LoadLayers?.bind(source);
      if (!read) continue;
      const { name } = source.constructor;
      source.LoadLayers = async (config) => {
        if (!configFiles.has(name)) configFiles.set(name, read(config));
        return configFiles.get(name)!;
      };
    }
  }

  protected initValidator(): void {
    if (schemaValidator === undefined) super.initValidator();
    this.Validator = schemaValidator ??= this.Validator;
  }

  public async resolve(): Promise<void> {
    await super.resolve();
    dropOwnCompiledDirs(this);
  }

  protected onLoad(): unknown {
    return {
      logger: {
        targets: [{ name: 'Memory', type: 'MemoryTarget', limit: 100000 }],
        rules: [{ name: '*', level: 'trace', target: 'Memory' }],
      },
      system: { dirs: { controllers: [dir('./../src/v3/controllers'), dir('./v3-app/support')] } },
      fs: { defaultProvider: 'fs-temp', providers: [{ service: 'fsNative', name: 'fs-temp', basePath: dir('./files') }] },
      http: {
        port: 0,
        cookie: { secret: COOKIE_SECRET },
        middlewares: [express.json({ limit: '5mb' }), express.urlencoded({ extended: true }), cookieParser(COOKIE_SECRET)],
        AcceptHeaders: 1,
      },
      authn: {
        // No authn.session.cookie: the shipped flags apply (SR-16).
        session: { service: 'MemorySessionStore', allowMemoryStore: true, expiration: { service: 'SlidingCappedExpiration', ttl: 120, maxLifetime: 1440 }, pendingTtlSeconds: 300 },
        strategies: [
          { name: 'local', service: 'V3AppPasswordStrategy' },
          { name: 'token', service: 'V3AppTokenStrategy' },
          { name: 'email-code', service: 'V3AppCodeStrategy' },
        ],
        throttle: { service: 'V3AppThrottle' },
        mfa: { steps: [{ name: 'totp', service: 'V3AppMfaStep' }] },
        freshAuth: { maxAgeSeconds: 300 },
        impersonation: { requirePassword: true, requireMfa: true, maxMinutes: 60 },
        // One loopback address and few principals make many calls per suite, far over the shipped limits; auth-rate-limit.test.ts and
        // auth-session-rate-limit.test.ts set their own.
        http: { rateLimit: Object.fromEntries([...Object.keys(AUTHN_HTTP_RATE_LIMITS), ...Object.keys(AUTHN_HTTP_SESSION_RATE_LIMITS)].map((name) => [name, { limit: 1_000_000 }])) },
      },
    };
  }
}

/** Adds `Access` to every answer it is asked to extend, and records the calls. */
export class V3AppResponseExtension extends AuthnResponseExtension {
  public static calls: { kind: string; principal: Principal }[] = [];

  public async extend(kind: 'login' | 'mfa' | 'role-switch' | 'impersonation' | 'whoami', principal: Principal, body: Record<string, unknown>): Promise<void> {
    V3AppResponseExtension.calls.push({ kind, principal });
    body.Access = { kind, id: principal.id, roles: principal.ceiling?.roles ?? null };
  }
}

/** A before hook on authn.session.start that sets the ceiling `answer` gives (none by default, the 3.0.1 behaviour) and records the calls. */
export class V3AppSessionStartHook extends ActionHook<'authn.session.start'> {
  public static answer: ((kind: 'login' | 'mfa', principal: Principal) => Ceiling | undefined) | undefined;
  public static calls: { kind: 'login' | 'mfa'; session: SessionHandle; principal: Principal }[] = [];

  readonly actions: readonly ActionPattern[] = ['authn.session.start'];

  public before(ctx: BeforeContext<'authn.session.start'>): void {
    const { kind, session, principal } = ctx.input;
    V3AppSessionStartHook.calls.push({ kind, session, principal });
    const ceiling = V3AppSessionStartHook.answer?.(kind, principal);
    if (ceiling !== undefined) ctx.input.ceiling = ceiling;
  }
}

export const identities = new FakeIdentityStore();
export const passwords = new MemoryPasswordCredentialStore();
export const throttle = new RecordingThrottle();
export const step = new FakeMfaStep({ name: 'totp', challenge: true });
export const guard = new FakeImpersonationGuard();
export const roles = new FakeRoleSource();
export const principals = new RecordingPrincipalFactory();
export const passwordStrategy = FakeStrategy.password({ identities, passwords, name: 'local' });
export const tokens = new Map<string, IdentityRef>();
export const tokenStrategy = FakeStrategy.bearer({ tokens, name: 'token' });

/** The code the app's email-code strategy accepts for every known login. */
export const KIT_CODE = '123456';
export const codeStrategy = new FakeStrategy({
  name: 'email-code',
  kinds: ['email-code'],
  interactive: true,
  keys: (c) => (c.kind === 'email-code' ? [{ kind: 'account', value: `code:${String(c.login).toLowerCase()}` }] : []),
  verify: async (c) => {
    if (c.kind !== 'email-code') return { ok: false, reason: 'unsupported_credentials' };
    const id = await identities.findByLogin(String(c.login));
    return id && c.code === KIT_CODE ? { ok: true, identity: id, method: 'email-code', assurance: 'aal1' } : { ok: false, reason: 'invalid_credentials' };
  },
});
export const events = new RecordingEventListener();

/** The instances the registrations of an app answer with. */
export interface AppFakes {
  identities: FakeIdentityStore;
  passwords: MemoryPasswordCredentialStore;
  throttle: AuthnThrottle;
  step: FakeMfaStep;
  guard: FakeImpersonationGuard;
  roles: FakeRoleSource;
  principals: RecordingPrincipalFactory;
  passwordStrategy: FakeStrategy;
  tokenStrategy: FakeStrategy;
  events: RecordingEventListener;
}

const shared: AppFakes = { identities, passwords, throttle, step, guard, roles, principals, passwordStrategy, tokenStrategy, events };

export interface AppOptions {
  /** In place of the fakes this file exports. */
  fakes?: AppFakes;
  /** Set over the app's configuration, by dotted path. */
  config?: Readonly<Record<string, unknown>>;
  /** Registrations over those of every app. */
  register?: (c: IContainer) => unknown;
  /** False leaves out RoleSource and ImpersonationGuard, which switch the role switch and impersonation routes on. */
  roleRoutes?: boolean;
}

/** Registers a named factory (registries look services up by the registration's name) that answers with `value()`. */
export function bind(c: IContainer, base: Class<unknown> | (abstract new (...args: never[]) => unknown), name: string, value: () => unknown): void {
  c.register({ [name]: () => value() }[name]).as(base);
}

function registerApp(c: IContainer, f: AppFakes, roleRoutes: boolean): void {
  bind(c, IdentityStore, 'V3AppIdentityStore', () => f.identities);
  bind(c, PasswordCredentialStore, 'V3AppPasswordStore', () => f.passwords);
  bind(c, PrincipalFactory, 'V3AppPrincipalFactory', () => f.principals);
  bind(c, AuthnThrottle, 'V3AppThrottle', () => f.throttle);
  bind(c, AuthnEventListener, 'V3AppEventSink', () => f.events);
  bind(c, AuthenticationStrategy, 'V3AppPasswordStrategy', () => f.passwordStrategy);
  bind(c, AuthenticationStrategy, 'V3AppTokenStrategy', () => f.tokenStrategy);
  bind(c, AuthenticationStrategy, 'V3AppCodeStrategy', () => codeStrategy);
  bind(c, MfaStep, 'V3AppMfaStep', () => f.step);
  c.register(V3AppResponseExtension).as(AuthnResponseExtension);
  c.register(V3AppSessionStartHook).as(ActionHook);
  // The impersonation start check, as users registers it.
  const startHook = new FakeImpersonationStartHook(() => f.guard);
  bind(c, ActionHook, 'V3AppImpersonationStartHook', () => startHook);
  if (!roleRoutes) return;
  bind(c, RoleSource, 'V3AppRoleSource', () => f.roles);
  bind(c, ImpersonationGuard, 'V3AppImpersonationGuard', () => f.guard);
}

/** A new app on the root container, without its http server; stopApp() puts the container back. */
export async function bootApp({ fakes = shared, config: values = {}, register, roleRoutes = true }: AppOptions = {}): Promise<void> {
  await createTestApp({
    configuration: class extends V3AppConfiguration {
      public async resolve(): Promise<void> {
        await super.resolve();
        for (const [path, value] of Object.entries(values)) this.set(path, value);
      }
    },
    register: async (c) => {
      registerApp(c, fakes, roleRoutes);
      await register?.(c);
    },
    resolve: [fsService],
  });
}

export async function startServer(): Promise<void> {
  try {
    await DI.resolve(Controllers);
  } catch (err) {
    // A ts-node compile error in a scanned controller comes out of the off-thread loader as an object without a
    // message, which mocha cannot report (test/lost-rejections.ts); inspect() still prints its diagnostic.
    throw err instanceof Error ? err : new Error(inspect(err));
  }
  await (await DI.resolve(HttpServer)).start();
}

export async function startApp(options?: AppOptions): Promise<void> {
  await bootApp(options);
  await startServer();
}

export const stopApp = disposeTestApps;

export const config = (): Configuration => DI.get(Configuration)!;

export function cookieName(): string {
  const c = config();
  return sessionCookieName(c.get<ISessionCookieConfig>('authn.session.cookie', {}) ?? {}, appEnvOf(c));
}

export const logLines = (): string[] => (DI.get(MemoryTarget) as MemoryTarget | undefined)?.getRecords().map((r) => JSON.stringify(r)) ?? [];

export function clearLog(): void {
  (DI.get(MemoryTarget) as MemoryTarget | undefined)?.clear();
}

function headerMap(raw: NodeJS.Dict<string | string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (name === 'set-cookie' || value === undefined) continue;
    out[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

/**
 * One request on its own connection (no keep-alive), so stopping the server never waits on a socket. A string body goes
 * out as it is, any other as JSON.
 */
function request(req: HttpRequest): Promise<HttpResponse> {
  const headers: Record<string, string> = { accept: 'application/json', connection: 'close' };
  for (const [name, value] of Object.entries(req.headers ?? {})) headers[name.toLowerCase()] = value;
  const cookies = Object.entries(req.cookies ?? {});
  if (cookies.length > 0) headers.cookie = cookies.map(([n, v]) => `${n}=${v}`).join('; ');
  let payload: Buffer | undefined;
  if (req.body !== undefined) {
    payload = Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    headers['content-type'] ??= 'application/json';
    headers['content-length'] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port: appPort(), method: req.method, path: req.path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const json = /json/i.test(res.headers['content-type'] ?? '');
        let body: unknown = text === '' ? undefined : text;
        if (json && text !== '') {
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
        }
        resolve({ status: res.statusCode ?? 0, headers: headerMap(res.headers), setCookie: res.headers['set-cookie'] ?? [], body });
      });
    });
    r.on('error', reject);
    r.end(payload);
  });
}

/** What `path` of an answer's body holds (the body itself without a path), checked by `is`, for a test that goes on with it. */
export function read<T>(body: unknown, is: (v: unknown) => v is T, path: string | readonly string[] = []): T {
  const value = getOwnPath(body, path);
  if (!is(value)) throw new Error(`the answer has no such '${String(path)}': ${JSON.stringify(body)}`);
  return value;
}

export const isRows = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every(isPlainObject);

/** The rows of a list answer. */
export const rowsOf = (res: HttpResponse): Record<string, unknown>[] => read(res.body, isRows);

/** The running app as the kit's requests reach it. */
export const appHttp = (): HttpPort => ({ send: request, origin: appOrigin(), sessionCookie: cookieName(), socketAddress: '127.0.0.1', probePath: `/${AUTHN_PROBE_PATH}`, routes: {}, volatileBodyFields: [] });

/** A browser on the app: its jar keeps the session cookie between calls, and unsafe methods carry the app's Origin. */
export class Client {
  public readonly answers: HttpResponse[] = [];
  private readonly jar = new CookieJar();

  /** `headers` go with every request. */
  constructor(
    cookie: string | null = null,
    private readonly headers: Readonly<Record<string, string>> = {},
  ) {
    this.cookie = cookie;
  }

  /** The session cookie as the server signed it. */
  public get cookie(): string | null {
    const value = this.jar.get(cookieName());
    return value === undefined ? null : decodeURIComponent(value);
  }

  public set cookie(value: string | null) {
    if (value === null) this.jar.clear();
    else this.jar.set(cookieName(), encodeURIComponent(value));
  }

  /** The raw session id behind the signed cookie value. */
  public get sessionId(): string | null {
    const id = this.cookie?.startsWith('s:') ? cs.unsign(this.cookie.slice(2), COOKIE_SECRET) : false;
    return id === false ? null : id;
  }

  public get(path: string, headers?: Record<string, string>): Promise<HttpResponse> {
    return this.send({ method: 'GET', path, headers });
  }

  public post(path: string, body?: unknown, headers?: Record<string, string>): Promise<HttpResponse> {
    return this.send({ method: 'POST', path, body, headers });
  }

  public del(path: string, body?: unknown, headers?: Record<string, string>): Promise<HttpResponse> {
    return this.send({ method: 'DELETE', path, body, headers });
  }

  public patch(path: string, body?: unknown, headers?: Record<string, string>): Promise<HttpResponse> {
    return this.send({ method: 'PATCH', path, body, headers });
  }

  public async send(req: HttpRequest): Promise<HttpResponse> {
    const res = await send({ http: appHttp() }, { ...req, headers: { ...this.headers, ...req.headers } }, this.jar);
    this.answers.push(res);
    return res;
  }
}

/** The signed cookie value for a raw session id, as the server sets it. */
export const signed = (rawId: string): string => 's:' + cs.sign(rawId, COOKIE_SECRET);

export interface KitUser {
  ref: IdentityRef;
  login: string;
  password: string;
}

export async function seedUser(o: { status?: Parameters<FakeIdentityStore['add']>[0]['status']; email?: boolean } = {}): Promise<KitUser> {
  const name = randomUUID();
  const login = `${name}@example.test`;
  const password = `Pass-${name}`;
  const ref = identities.add({ login, ...(o.email === false ? {} : { email: login }), ...(o.status ? { status: o.status } : {}) });
  await passwords.set(ref, fakeHash(password));
  return { ref, login, password };
}

/** Logs `u` in through POST /auth/login and returns the client holding the cookie. */
export async function loggedIn(u: KitUser): Promise<Client>;
export async function loggedIn<C extends Client>(u: KitUser, c: C): Promise<C>;
export async function loggedIn(u: KitUser, c = new Client()): Promise<Client> {
  const res = await c.post('/auth/login', { login: u.login, password: u.password });
  if (res.status !== 200 || c.cookie === null) throw new Error(`login answered ${res.status} ${JSON.stringify(res.body)}`);
  return c;
}

/** Enrols `u` in the second factor and logs in with the password alone: a pending session. */
export async function loggedInPending(u: KitUser): Promise<Client> {
  step.enrol(u.ref);
  const c = await loggedIn(u);
  const [{ body }] = c.answers;
  if (getOwnPath(body, 'MfaRequired') === undefined) throw new Error(`the login asked for no second factor: ${JSON.stringify(body)}`);
  return c;
}

/** Logs in an MFA-enrolled `u` and completes the step: an aal2 session. */
export async function loggedInAal2(u: KitUser): Promise<Client> {
  const c = await loggedInPending(u);
  const res = await c.post('/auth/mfa/verify', { code: step.nextCode(u.ref) });
  if (res.status !== 200) throw new Error(`mfa verify answered ${res.status} ${JSON.stringify(res.body)}`);
  return c;
}

/** A token of `owner` that the fake token strategy takes. */
export function fakeTokenOf(owner: IdentityRef): string {
  const token = `spt_${randomUUID()}`;
  tokens.set(token, owner);
  return token;
}

/** A caller without a cookie whose requests carry `token`. */
export const withToken = (token: string): Client => new Client(null, { authorization: `Bearer ${token}` });

/** Who the app takes `c` for: the body of the probe route. */
export async function probe(c: Client): Promise<unknown> {
  const res = await c.get(`/${AUTHN_PROBE_PATH}`);
  if (res.status !== 200) throw new Error(`the probe answered ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export const reauthAttempts = () => throttle.attempts.filter((a) => a.flow === 'reauth');

export function resetRecorders(): void {
  throttle.attempts.length = 0;
  throttle.succeeds.length = 0;
  passwordStrategy.verifyCalls.length = 0;
  V3AppResponseExtension.calls.length = 0;
  V3AppSessionStartHook.calls.length = 0;
  V3AppSessionStartHook.answer = undefined;
  events.clear();
}

/** The session cookie an answer sets, its value as the server signed it. */
export function sessionSetCookie(res: HttpResponse): SetCookie | undefined {
  const set = sessionCookieOf({ http: appHttp() }, res);
  return set && { ...set, value: decodeURIComponent(set.value) };
}
