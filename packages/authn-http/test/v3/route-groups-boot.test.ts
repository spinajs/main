import 'mocha';
import { expect } from 'chai';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHILD = join(PKG_ROOT, 'test', 'v3', 'route-groups-app.cjs');

type Group = 'password' | 'mfa' | 'tokens' | 'keys' | 'admin';
/** `admin`: a CredentialAdminRule, as users registers one. */
type Package = 'local' | 'totp' | 'token' | 'keys' | 'admin';

/** Design §22.11: each N8b route group and the strategy package (or hook) whose service switches it on. */
const PACKAGE_OF: Record<Group, Package> = { password: 'local', mfa: 'totp', tokens: 'token', keys: 'keys', admin: 'admin' };
const GROUPS = Object.keys(PACKAGE_OF) as Group[];
const ALL: Package[] = ['local', 'totp', 'token', 'keys', 'admin'];

const ADMIN_TARGET = '/authn/admin/users/00000000-0000-4000-8000-000000000000';

/** Each credential admin route is also off without its own service; the session issuer is always there. */
const ADMIN_ROUTE_PACKAGE: Record<string, Package | null> = {
  [`POST ${ADMIN_TARGET}/password-reset`]: 'local',
  [`POST ${ADMIN_TARGET}/mfa-reset`]: 'totp',
  [`DELETE ${ADMIN_TARGET}/sessions`]: null,
  [`DELETE ${ADMIN_TARGET}/tokens`]: 'token',
};

interface Answer {
  group: Group;
  status: number;
  error: string | null;
}

interface Boot {
  packages: Package[];
  bootstrappers: string[];
  sessionProviders: string[];
  registered: Record<'PasswordService' | 'TotpService' | 'TokenService' | 'KeyRegistry' | 'CredentialAdminRule', boolean>;
  routes: string[];
  controllers: string[];
  anonymous: Record<string, Answer>;
  login: number;
  whoami: number;
  session: Record<string, Answer>;
  touched: { attempts: string[]; succeeds: string[]; events: string[] };
  control: { status: number; error: string | null; attempts: string[]; events: string[] } | null;
}

/** What an anonymous caller hears from a mounted group: the route's own policies and field checks. */
const OPEN: Record<string, Omit<Answer, 'group'>> = {
  'GET /auth/password/policy': { status: 200, error: null },
  'POST /auth/password/reset-request': { status: 400, error: 'invalid_login' },
  'POST /auth/password/reset': { status: 401, error: 'E_AUTH_FAILED' },
  'PATCH /user/password': { status: 401, error: 'unauthenticated' },
  'GET /user/mfa': { status: 401, error: 'unauthenticated' },
  'POST /user/mfa': { status: 401, error: 'unauthenticated' },
  'POST /user/mfa/confirm': { status: 401, error: 'unauthenticated' },
  'POST /user/mfa/disable': { status: 401, error: 'unauthenticated' },
  'POST /user/mfa/recovery-codes': { status: 401, error: 'unauthenticated' },
  'GET /user/tokens': { status: 401, error: 'unauthenticated' },
  'POST /user/tokens': { status: 401, error: 'unauthenticated' },
  'DELETE /user/tokens/00000000-0000-4000-8000-000000000000': { status: 401, error: 'unauthenticated' },
  'POST /user/tokens/00000000-0000-4000-8000-000000000000/rotate': { status: 401, error: 'unauthenticated' },
  'PATCH /user/tokens/00000000-0000-4000-8000-000000000000': { status: 401, error: 'unauthenticated' },
  'POST /auth/tokens/revoke': { status: 200, error: null },
  'GET /user/keys': { status: 401, error: 'unauthenticated' },
  'POST /user/keys': { status: 401, error: 'unauthenticated' },
  'DELETE /user/keys/some-kid': { status: 401, error: 'unauthenticated' },
  'POST /auth/keys/challenge': { status: 401, error: 'unauthenticated' },
  'POST /auth/keys/login': { status: 401, error: 'E_AUTH_FAILED' },
  ...Object.fromEntries(Object.keys(ADMIN_ROUTE_PACKAGE).map((route) => [route, { status: 401, error: 'unauthenticated' }])),
};

/** What a path no route serves answers: no `error` code that could name the group. */
const NO_ROUTE = { status: 404, error: null };

/** The routes N8b mounts (password 4, MFA 5, tokens 5, keys 5), as express lists them. */
const N8B_ROUTES: Record<Group, string[]> = {
  password: ['GET /auth/password/policy', 'POST /auth/password/reset-request', 'POST /auth/password/reset', 'PATCH /user/password'],
  mfa: ['GET /user/mfa', 'POST /user/mfa', 'POST /user/mfa/confirm', 'POST /user/mfa/disable', 'POST /user/mfa/recovery-codes'],
  tokens: ['GET /user/tokens', 'POST /user/tokens', 'DELETE /user/tokens/:uuid', 'POST /user/tokens/:uuid/rotate', 'PATCH /user/tokens/:uuid', 'POST /auth/tokens/revoke'],
  keys: ['GET /user/keys', 'POST /user/keys', 'DELETE /user/keys/:kid', 'POST /auth/keys/challenge', 'POST /auth/keys/login'],
  admin: ['POST /authn/admin/users/:uuid/password-reset', 'POST /authn/admin/users/:uuid/mfa-reset', 'DELETE /authn/admin/users/:uuid/sessions', 'DELETE /authn/admin/users/:uuid/tokens'],
};

/** The controllers that no service switches. */
const ALWAYS = ['AuthnLoginController', 'AuthnMfaController', 'AuthnReauthController', 'AuthnSessionsController'];
const CONTROLLERS_OF: Record<Group, string[]> = {
  // authn-local's PasswordService also sends codes, and the package verifies addresses too.
  password: ['AuthnPasswordController', 'AuthnCodeLoginController', 'AuthnVerificationController'],
  mfa: ['AuthnMfaEnrolmentController'],
  tokens: ['AuthnTokensController', 'AuthnTokenRevocationController'],
  keys: ['AuthnKeysController'],
  admin: ['AuthnCredentialAdminController'],
};

interface Case {
  packages: Package[];
  blocklist?: string;
  /** Classes of authn-local that the app unregisters. */
  unregister?: string[];
}

// Every package is absent and present at least once.
const CASES: Case[] = [
  { packages: [] },
  { packages: ['local'] },
  { packages: ['totp'] },
  { packages: ['token'] },
  { packages: ['keys'] },
  { packages: ['admin'] },
  { packages: ALL },
];

const label = (c: Case) => `${c.packages.length === 0 ? 'no strategy package' : c.packages.length === ALL.length ? 'every strategy package' : c.packages.join(', ')}`;
const isOn = (c: Case, g: Group) => c.packages.includes(PACKAGE_OF[g]);
/** A route of a group that is on, and for a credential admin route its own service too. */
const routeOn = (c: Case, g: Group, route: string): boolean => isOn(c, g) && (g !== 'admin' || ADMIN_ROUTE_PACKAGE[route] === null || c.packages.includes(ADMIN_ROUTE_PACKAGE[route]!));
/** Express matches `:a` and `:b` alike, so two routes that differ only in a parameter name clash. */
const routeShape = (route: string): string => route.replace(/:\w+/g, ':param');

const children: ChildProcess[] = [];
const cacheDirs = new Map<Case, string>();

function boot(c: Case): Promise<Boot> {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const off = GROUPS.filter((g) => !isOn(c, g));
  const cacheDir = mkdtempSync(join(tmpdir(), 'authn-http-route-groups-'));
  cacheDirs.set(c, cacheDir);
  return new Promise((done, fail) => {
    // The runner's cwd, not PKG_ROOT: @spinajs/configuration loads the shipped configs of every node_modules above the
    // cwd, so the child has to find the same ones this process found.
    const child = spawn(process.execPath, [CHILD, c.packages.join(','), off.join(','), cacheDir, c.blocklist ?? '', (c.unregister ?? []).join(',')], { cwd: process.cwd(), env, timeout: 150000, killSignal: 'SIGKILL' });
    children.push(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', fail);
    child.on('close', (code, signal) => {
      if (code !== 0) return fail(new Error(`${label(c)}: ${signal ? `killed by ${signal}` : `exit ${code}`}\n${err}`));
      const lines = out.trim().split(/\r?\n/);
      try {
        done(JSON.parse(lines[lines.length - 1]) as Boot);
      } catch (e) {
        fail(new Error(`${label(c)}: no JSON result (${(e as Error).message})\n${out}\n${err}`));
      }
    });
  });
}

describe('each 3.0 route group only with its service (N8b task 6, design §22.11)', function () {
  this.timeout(240000);

  const boots = new Map<Case, Boot>();

  before(async () => {
    const results = await Promise.all(CASES.map((c) => boot(c)));
    CASES.forEach((c, i) => boots.set(c, results[i]));
  });

  after(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    for (const dir of cacheDirs.values()) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    cacheDirs.clear();
  });

  for (const c of CASES) {
    describe(label(c), () => {
      it('mounts the controllers of the packages named and no other, with no users bootstrapper and one session provider', () => {
        const b = boots.get(c)!;
        expect(b.bootstrappers).to.not.include('RbacBootstrapper');
        expect(b.sessionProviders).to.deep.eq(['MemorySessionStore']);
        expect([...b.controllers].sort()).to.deep.eq([...ALWAYS, ...GROUPS.filter((g) => isOn(c, g)).flatMap((g) => CONTROLLERS_OF[g])].sort());
        expect(readdirSync(cacheDirs.get(c)!), 'the controller cache of this child alone').to.not.be.empty;
        expect(b.registered).to.deep.eq({ PasswordService: isOn(c, 'password'), TotpService: isOn(c, 'mfa'), TokenService: isOn(c, 'tokens'), KeyRegistry: isOn(c, 'keys'), CredentialAdminRule: isOn(c, 'admin') });
      });

      it('an anonymous call gets the 404 of a path no route serves from every route of a group that is off, before any authentication policy, and the route answer of every group that is on', () => {
        const b = boots.get(c)!;
        expect(Object.keys(b.anonymous)).to.have.members(Object.keys(OPEN));
        for (const [route, answer] of Object.entries(b.anonymous)) {
          const on = routeOn(c, answer.group, route);
          const expected = on ? OPEN[route] : NO_ROUTE;
          expect({ status: answer.status, error: answer.error }, `${route} (${answer.group} ${on ? 'on' : 'off'})`).to.deep.eq(expected);
        }
      });

      it('a stale session sending reauthPassword, an old password or a code gets the 404 of a path no route serves from every route of a group that is off, which neither re-authenticates nor touches a throttle', () => {
        const b = boots.get(c)!;
        expect([b.login, b.whoami], 'login, then the session works').to.deep.eq([200, 200]);
        const off = GROUPS.filter((g) => !isOn(c, g));
        expect([...new Set(Object.values(b.session).map((a) => a.group))].sort()).to.deep.eq([...off].sort());
        for (const [route, answer] of Object.entries(b.session)) expect({ status: answer.status, error: answer.error }, route).to.deep.eq(NO_ROUTE);
        expect(b.touched).to.deep.eq({ attempts: [], succeeds: [], events: [] });
      });

      if (isOn(c, 'tokens')) {
        it('the same probe sees a re-authentication where a route runs one: an open POST /user/tokens verifies reauthPassword', () => {
          const control = boots.get(c)!.control;
          expect(control).to.deep.include({ status: 400, error: 'invalid_expiry', attempts: ['reauth'] });
          expect(control!.events[0]).to.eq('reauth/success');
        });
      }
    });
  }

  it('an unknown authn.local.policy.blocklist stops the start, not the first password change', async () => {
    const failure = await boot({ packages: ['local'], blocklist: 'NoSuchBlocklist' }).then(
      () => null,
      (err: Error) => err.message,
    );
    expect(failure).to.include('NoSuchBlocklist');
  });

  it('the verification routes stay off while LocalAddressVerificationService is unregistered', async () => {
    const { controllers } = await boot({ packages: ['local'], unregister: ['LocalAddressVerificationService'] });
    expect([...controllers].sort()).to.deep.eq([...ALWAYS, 'AuthnPasswordController', 'AuthnCodeLoginController'].sort());
  });

  describe('lane route table', () => {
    it('two routes that differ only in a parameter name have one shape', () => {
      expect(routeShape('DELETE /user/x/:a')).to.eq(routeShape('DELETE /user/x/:b'));
      expect(routeShape('DELETE /user/x/:a')).to.not.eq(routeShape('DELETE /user/y/:a'));
    });

    it('with every strategy package loaded each N8b route is mounted exactly once and no method and path twice across the N8a and N8b controllers', () => {
      for (const c of CASES.filter((x) => x.packages.length === ALL.length)) {
        const { routes } = boots.get(c)!;
        const shapes = routes.map(routeShape);
        for (const route of GROUPS.flatMap((g) => N8B_ROUTES[g]))
          expect(
            routes.filter((r) => r === route),
            `${label(c)}: ${route}`,
          ).to.have.length(1);
        expect(
          shapes.filter((r, i) => shapes.indexOf(r) !== i),
          label(c),
        ).to.deep.eq([]);
      }
    });

    it('the routes of a group are in the route table only with its package', () => {
      for (const c of CASES) for (const g of GROUPS) for (const route of N8B_ROUTES[g]) expect(boots.get(c)!.routes.includes(route), `${label(c)}: ${route}`).to.eq(isOn(c, g));
    });
  });
});
