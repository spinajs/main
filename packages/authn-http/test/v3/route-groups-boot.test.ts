import 'mocha';
import { expect } from 'chai';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHILD = join(PKG_ROOT, 'test', 'v3', 'route-groups-app.cjs');

const USER = { login: 'route-groups@example.test', password: 'Route-Groups-Pass-1' };
const NEW_PASSWORD = 'Brand-New-Pass-1';
/** A re-authentication, which a route that takes one runs for a stale session. */
const REAUTH = { reauthPassword: USER.password };

interface Answer {
  status: number;
  error: string | null;
}

const UNAUTHENTICATED: Answer = { status: 401, error: 'unauthenticated' };
const FAILED: Answer = { status: 401, error: 'E_AUTH_FAILED' };
const OK: Answer = { status: 200, error: null };
/** What a path no route serves answers: no `error` code that could name the group. */
const NO_ROUTE: Answer = { status: 404, error: null };

/** `admin`: a CredentialAdminRule, as users registers one. */
type Package = 'local' | 'totp' | 'token' | 'keys' | 'admin';

interface Route {
  /** What a session sends. */
  body?: object;
  /** What an anonymous caller sends when it differs: an open route refuses it before its service, which has no database here. */
  anonymousBody?: object;
  /** What an anonymous caller hears from the mounted route; `UNAUTHENTICATED` by default. */
  open?: Answer;
  /** The package of the service the route needs besides the one that mounts its group. */
  needs?: Package;
}

interface Group {
  /** The service that the package registers and that mounts the group. */
  service: string;
  controllers: string[];
  /** By method and path, as express lists them. */
  routes: Record<string, Route>;
}

const GROUPS: Record<Package, Group> = {
  local: {
    service: 'PasswordService',
    // authn-local's PasswordService also sends codes and verifies addresses.
    controllers: ['AuthnPasswordController', 'AuthnCodeLoginController', 'AuthnVerificationController'],
    routes: {
      'GET /auth/password/policy': { open: OK },
      'POST /auth/password/reset-request': { body: { login: USER.login }, anonymousBody: {}, open: { status: 400, error: 'invalid_login' } },
      'POST /auth/password/reset': { body: { login: USER.login, secret: 'x', password: NEW_PASSWORD }, anonymousBody: { password: NEW_PASSWORD }, open: FAILED },
      'PATCH /user/password': { body: { oldPassword: USER.password, password: NEW_PASSWORD } },
    },
  },
  totp: {
    service: 'TotpService',
    controllers: ['AuthnMfaEnrolmentController'],
    routes: {
      'GET /user/mfa': {},
      'POST /user/mfa': { body: REAUTH },
      'POST /user/mfa/confirm': { body: { code: '123456' } },
      'POST /user/mfa/disable': { body: { code: '123456', ...REAUTH } },
      'POST /user/mfa/recovery-codes': { body: REAUTH },
    },
  },
  token: {
    service: 'TokenService',
    controllers: ['AuthnTokensController', 'AuthnTokenRevocationController'],
    routes: {
      'GET /user/tokens': {},
      'POST /user/tokens': { body: { name: 'boot', expiresAt: new Date(Date.now() + 86400000).toISOString(), ...REAUTH } },
      'DELETE /user/tokens/:uuid': {},
      'POST /user/tokens/:uuid/rotate': { body: REAUTH },
      'PATCH /user/tokens/:uuid': { body: { name: 'renamed' } },
      'POST /auth/tokens/revoke': { body: { token: 'spt_unknown' }, anonymousBody: {}, open: OK },
    },
  },
  keys: {
    service: 'KeyRegistry',
    controllers: ['AuthnKeysController'],
    routes: {
      'GET /user/keys': {},
      'POST /user/keys': { body: { jwk: { kty: 'OKP', crv: 'Ed25519', x: 'A'.repeat(43) }, proof: { challengeId: 'x', signature: 'y' }, ...REAUTH } },
      'DELETE /user/keys/:kid': {},
      'POST /auth/keys/challenge': { body: { purpose: 'register' } },
      'POST /auth/keys/login': { body: { keyId: 'some-kid', challengeId: 'x', signature: 'y' }, open: FAILED },
    },
  },
  admin: {
    service: 'CredentialAdminRule',
    controllers: ['AuthnCredentialAdminController'],
    routes: {
      'POST /authn/admin/users/:uuid/password-reset': { body: { sendReset: false, ...REAUTH }, needs: 'local' },
      'POST /authn/admin/users/:uuid/mfa-reset': { body: REAUTH, needs: 'totp' },
      'DELETE /authn/admin/users/:uuid/sessions': { body: REAUTH },
      'DELETE /authn/admin/users/:uuid/tokens': { body: REAUTH, needs: 'token' },
    },
  },
};
const ALL = Object.keys(GROUPS) as Package[];
/** The controllers that no service switches. */
const ALWAYS = ['AuthnLoginController', 'AuthnMfaController', 'AuthnReauthController', 'AuthnSessionsController'];

/** One request of the child, as `ChildInput.probes` names it. */
interface Probe extends Route {
  route: string;
  method: string;
  path: string;
  /** Probed with a session too. */
  off: boolean;
}

/** The argument of route-groups-app.cjs. */
interface ChildInput {
  packages: Package[];
  cacheDir: string;
  user: typeof USER;
  probes: Probe[];
}

interface Boot {
  bootstrappers: string[];
  sessionProviders: string[];
  registered: Record<string, boolean>;
  routes: string[];
  controllers: string[];
  anonymous: Record<string, Answer>;
  login: number;
  whoami: number;
  session: Record<string, Answer>;
  touched: { attempts: string[]; succeeds: string[]; events: string[] };
  control: { withoutPassword: Answer; withPassword: Answer; attempts: string[]; events: string[] } | null;
}

const ROUTES = ALL.flatMap((group) => Object.entries(GROUPS[group].routes).map(([route, options]) => ({ route, group, ...options })));

/** The routes that answer with `packages` loaded: their group is mounted and their own service is there. */
const answering = (packages: Package[]) => ROUTES.filter((r) => packages.includes(r.group) && (r.needs === undefined || packages.includes(r.needs)));

function probesOf(packages: Package[]): Probe[] {
  const on = answering(packages);
  return ROUTES.map((r) => {
    const [method, path] = r.route.split(' ');
    return { ...r, method, path: path.replace(':uuid', '00000000-0000-4000-8000-000000000000').replace(':kid', 'some-kid'), off: !on.includes(r) };
  });
}

const answers = (routes: { route: string }[], answer: (route: string) => Answer) => Object.fromEntries(routes.map(({ route }) => [route, answer(route)]));

const label = (packages: Package[]) => (packages.length === 0 ? 'no strategy package' : packages.length === ALL.length ? 'every strategy package' : packages.join(', '));

const children: ChildProcess[] = [];
const cacheDirs = new Map<Package[], string>();

function boot(packages: Package[]): Promise<Boot> {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const cacheDir = mkdtempSync(join(tmpdir(), 'authn-http-route-groups-'));
  cacheDirs.set(packages, cacheDir);
  const input: ChildInput = { packages, cacheDir, user: USER, probes: probesOf(packages) };
  return new Promise((done, fail) => {
    // The runner's cwd, not PKG_ROOT: @spinajs/configuration loads the shipped configs of every node_modules above the
    // cwd, so the child has to find the same ones this process found.
    const child = spawn(process.execPath, [CHILD, JSON.stringify(input)], { cwd: process.cwd(), env, timeout: 150000, killSignal: 'SIGKILL' });
    children.push(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', fail);
    child.on('close', (code, signal) => {
      if (code !== 0) return fail(new Error(`${label(packages)}: ${signal ? `killed by ${signal}` : `exit ${code}`}\n${err}`));
      const lines = out.trim().split(/\r?\n/);
      try {
        done(JSON.parse(lines[lines.length - 1]) as Boot);
      } catch (e) {
        fail(new Error(`${label(packages)}: no JSON result (${(e as Error).message})\n${out}\n${err}`));
      }
    });
  });
}

describe('each route group only with its service', function () {
  this.timeout(240000);

  // Every package is absent and present at least once.
  const CASES: Package[][] = [[], ...ALL.map((p) => [p]), ALL];
  const boots = new Map<Package[], Boot>();

  before(async () => {
    const results = await Promise.all(CASES.map(boot));
    CASES.forEach((packages, i) => boots.set(packages, results[i]));
  });

  after(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    for (const dir of cacheDirs.values()) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    cacheDirs.clear();
  });

  for (const packages of CASES) {
    describe(label(packages), () => {
      it('mounts the controllers of the packages named and no other, with no users bootstrapper and one session provider', () => {
        const b = boots.get(packages)!;
        expect(b.bootstrappers).to.not.include('RbacBootstrapper');
        expect(b.sessionProviders).to.deep.eq(['MemorySessionStore']);
        expect(b.controllers).to.have.members([...ALWAYS, ...packages.flatMap((p) => GROUPS[p].controllers)]);
        expect(readdirSync(cacheDirs.get(packages)!), 'the controller cache of this child alone').to.not.be.empty;
        expect(b.registered).to.deep.eq(Object.fromEntries(ALL.map((p) => [GROUPS[p].service, packages.includes(p)])));
      });

      it('mounts each route of their groups once and none of another group', () => {
        const listed = ROUTES.map((r) => r.route);
        expect(boots.get(packages)!.routes.filter((route) => listed.includes(route))).to.have.members(packages.flatMap((p) => Object.keys(GROUPS[p].routes)));
      });

      it('an anonymous call gets the 404 of a path no route serves from every route that is off, before any authentication policy, and the answer of the route from every other', () => {
        const on = new Map(answering(packages).map((r) => [r.route, r.open ?? UNAUTHENTICATED]));
        expect(boots.get(packages)!.anonymous).to.deep.eq(answers(ROUTES, (route) => on.get(route) ?? NO_ROUTE));
      });

      it('a stale session sending reauthPassword, an old password or a code gets the 404 of a path no route serves from every route that is off, which neither re-authenticates nor touches a throttle', () => {
        const b = boots.get(packages)!;
        expect([b.login, b.whoami], 'login, then the session works').to.deep.eq([200, 200]);
        expect(b.session).to.deep.eq(
          answers(
            probesOf(packages).filter((p) => p.off),
            () => NO_ROUTE,
          ),
        );
        expect(b.touched).to.deep.eq({ attempts: [], succeeds: [], events: [] });
      });

      if (packages.includes('token')) {
        it('the same probe sees a re-authentication where a route runs one: an open POST /user/tokens verifies reauthPassword', () => {
          const control = boots.get(packages)!.control!;
          expect(control.withoutPassword, 'the session is stale').to.deep.eq({ status: 403, error: 'fresh_auth_required' });
          expect(control.withPassword).to.deep.eq({ status: 400, error: 'invalid_expiry' });
          expect(control.attempts).to.deep.eq(['reauth']);
          expect(control.events[0]).to.eq('reauth/success');
        });
      }
    });
  }
});
