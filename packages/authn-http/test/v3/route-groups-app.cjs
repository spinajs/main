// The child app of route-groups-boot.test.ts: the built package as an app loads it, with the 3.0 controllers scanned
// and only the named strategy packages loaded. No database: the probes stop at the authentication policies and the
// field checks. Takes a `ChildInput` of the test as its one argument, prints one JSON line.
//
// A .cjs file so it runs as a plain script whatever the package type; it loads the build with `import()`.

const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const { packages: PACKAGES, cacheDir, user: USER, probes: PROBES } = JSON.parse(process.argv[2]);
const PKG_ROOT = resolve(__dirname, '..', '..');
const WORKSPACE = resolve(PKG_ROOT, '..');

const load = (spec) => import(spec);
const loadFile = (path) => load(pathToFileURL(path).href);
const lib = (pkg, file) => join(WORKSPACE, pkg, 'lib', file);

const COOKIE_SECRET = 'route-groups-' + 'Zq8Lw2Rt'.repeat(6);

async function send(origin, { method, path, body }, cookie) {
  const headers = { accept: 'application/json', origin };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${origin}${path}`, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  return { status: res.status, body: text === '' ? null : JSON.parse(text), setCookie: res.headers.getSetCookie() };
}

const answerOf = ({ status, body }) => ({ status, error: typeof body?.error === 'string' ? body.error : (body?.error?.code ?? null) });

async function main() {
  for (const k of ['NODE_ENV', 'APP_ENV']) delete process.env[k];

  const { DI, Bootstrapper } = await load('@spinajs/di');
  const { FrameworkConfiguration } = await load('@spinajs/configuration');
  const { Controllers, HttpServer } = await load('@spinajs/http');
  await load('@spinajs/log');
  const { fsService } = await load('@spinajs/fs');
  const contracts = await load('@spinajs/authn/contracts');
  const authnHooks = await load('@spinajs/authn/hooks');
  const kit = await load('@spinajs/authn-testing');
  const { createTestApp } = await load('@spinajs/testing');
  const express = (await load('express')).default ?? (await load('express'));
  const cookieParser = (await load('cookie-parser')).default ?? (await load('cookie-parser'));
  const { SessionProvider } = await load('@spinajs/authn-session');

  const controllersDir = join(PKG_ROOT, 'lib', 'v3', 'controllers');

  class RouteGroupsConfiguration extends FrameworkConfiguration {
    async resolve() {
      await super.resolve();
      // Shipped configs add their compiled controller dirs (users-http's among them); this app scans authn-http's only one,
      // v3/controllers (pinned in shipped-config.test.ts).
      this.set(['system', 'dirs', 'controllers'], [controllersDir]);
      // The children of one test run in parallel from one cwd; sharing @spinajs/http's controller cache there, one child
      // read an entry another was still writing.
      this.set(
        ['fs', 'providers'],
        this.get(['fs', 'providers']).map((p) => (p.name === '__fs_controller_cache__' ? { ...p, basePath: cacheDir } : p)),
      );
    }

    onLoad() {
      return {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
        system: { dirs: { controllers: [controllersDir] } },
        fs: { defaultProvider: 'fs-temp', providers: [{ service: 'fsNative', name: 'fs-temp', basePath: join(PKG_ROOT, 'test', 'files') }] },
        http: { port: 0, cookie: { secret: COOKIE_SECRET }, middlewares: [express.json(), cookieParser(COOKIE_SECRET)], AcceptHeaders: 1 },
        authn: {
          session: { service: 'MemorySessionStore', allowMemoryStore: true, expiration: { service: 'SlidingCappedExpiration', ttl: 120, maxLifetime: 1440 }, pendingTtlSeconds: 300 },
          strategies: [{ name: 'local', service: 'RouteGroupsPasswordStrategy' }],
          throttle: { service: 'RouteGroupsThrottle' },
          ...(PACKAGES.includes('totp') ? { mfa: { steps: [{ name: 'totp', service: 'TotpMfaStep' }], encryptionKey: { secret: 'ab'.repeat(32) } } } : {}),
          // Without an audience the key routes do not mount.
          ...(PACKAGES.includes('keys') ? { keys: { assertion: { audience: 'https://route-groups.example.test' } } } : {}),
        },
      };
    }
  }

  const identities = new kit.FakeIdentityStore();
  const passwords = new kit.MemoryPasswordCredentialStore();
  const throttle = new kit.RecordingThrottle();
  const events = new kit.RecordingEventListener();
  const principals = new kit.RecordingPrincipalFactory();
  const strategy = kit.FakeStrategy.password({ identities, passwords, name: 'local' });
  const bind = (base, name, value) => DI.register({ [name]: () => value }[name]).as(base);

  async function register() {
    bind(contracts.IdentityStore, 'RouteGroupsIdentityStore', identities);
    bind(contracts.PasswordCredentialStore, 'RouteGroupsPasswordStore', passwords);
    bind(contracts.PrincipalFactory, 'RouteGroupsPrincipalFactory', principals);
    bind(contracts.AuthnThrottle, 'RouteGroupsThrottle', throttle);
    bind(contracts.AuthnEventListener, 'RouteGroupsEventSink', events);
    bind(contracts.AuthenticationStrategy, 'RouteGroupsPasswordStrategy', strategy);
    await (await loadFile(join(PKG_ROOT, 'lib', 'v3', 'register.js'))).registerAuthnHttpV3();

    for (const p of PACKAGES) {
      if (p === 'local') await load('@spinajs/authn-local');
      else if (p === 'token') await loadFile(lib('authn-token', join('service', 'index.js')));
      else if (p === 'keys') await load('@spinajs/authn-keys');
      // users' AuthzCredentialAdminRule needs @spinajs/users; any rule class switches the group on.
      else if (p === 'admin') {
        const { ActionHook } = await load('@spinajs/hooks');
        class RouteGroupsCredentialAdminRule extends authnHooks.CredentialAdminRule {
          async allowed() {
            return { ok: false, code: 'forbidden' };
          }
        }
        DI.register(RouteGroupsCredentialAdminRule).as(ActionHook);
      } else if (p === 'totp') {
        await load('@spinajs/authn-totp/service');
        // TotpMfaStep needs a store for login's enrolment check; nobody is enrolled here.
        const { MfaSecretStore } = await loadFile(lib('authn-totp', join('store', 'store.js')));
        bind(MfaSecretStore, 'RouteGroupsMfaStore', { get: async () => null });
      } else throw new Error(`unknown package ${p}`);
    }
  }

  // Seven of these start at once and read the configuration of every package.
  const app = await createTestApp({ configuration: RouteGroupsConfiguration, register, resolve: [fsService, Controllers, HttpServer], bootTimeout: 120000 });
  const server = DI.get(HttpServer);
  await server.start();
  const origin = `http://127.0.0.1:${server.Server.address().port}`;

  const routes = [];
  for (const ci of await DI.get(Controllers).Controllers) {
    for (const layer of ci.instance?.Router?.stack ?? []) {
      if (!layer.route) continue;
      for (const [method, on] of Object.entries(layer.route.methods)) if (on) routes.push(`${method.toUpperCase()} ${layer.route.path}`);
    }
  }
  const controllers = (await DI.get(Controllers).Controllers).map((c) => c.type.name);

  const anonymous = {};
  for (const p of PROBES) anonymous[p.route] = answerOf(await send(origin, { ...p, body: p.anonymousBody ?? p.body }));

  const ref = identities.add({ login: USER.login, email: USER.login });
  await passwords.set(ref, kit.fakeHash(USER.password));
  const login = await send(origin, { method: 'POST', path: '/auth/login', body: USER });
  const cookie = login.setCookie.map((c) => c.split(';')[0]).join('; ');
  // Past authn.freshAuth.maxAgeSeconds: from here on a route that ran its fresh-auth check would verify reauthPassword.
  const clock = new kit.FakeClock();
  clock.install();
  clock.tick(10 * 60 * 1000);
  const whoami = await send(origin, { method: 'GET', path: '/auth' }, cookie);

  /** What the throttle and the audit saw while `run` ran. */
  async function touchedBy(run) {
    const before = { attempts: throttle.attempts.length, succeeds: throttle.succeeds.length, events: events.all().length };
    await run();
    return {
      attempts: throttle.attempts.slice(before.attempts).map((a) => a.flow),
      succeeds: throttle.succeeds.slice(before.succeeds).map((a) => a.flow),
      events: events
        .all()
        .slice(before.events)
        .map((e) => `${e.type}/${e.outcome}`),
    };
  }

  const session = {};
  const touched = await touchedBy(async () => {
    for (const p of PROBES.filter((probe) => probe.off)) session[p.route] = answerOf(await send(origin, p, cookie));
  });

  // The same probe can see a re-authentication: with the token routes on, the stale session's reauthPassword is verified
  // before TokenService refuses an expiry past its cap (a body the DTO refuses would answer before any re-authentication).
  let control = null;
  if (PACKAGES.includes('token')) {
    const create = async (body) => answerOf(await send(origin, { method: 'POST', path: '/user/tokens', body: { name: 'boot', expiresAt: '2999-01-01T00:00:00Z', ...body } }, cookie));
    const withoutPassword = await create({});
    let withPassword;
    const { attempts, events: seen } = await touchedBy(async () => {
      withPassword = await create({ reauthPassword: USER.password });
    });
    control = { withoutPassword, withPassword, attempts, events: seen };
  }

  // After the probes, so a request that loaded a package shows here. The configuration loader reads every
  // package's config file, users' included, and users' bootstrapper registers on import.
  const bootstrappers = (DI.getRegisteredTypes(Bootstrapper) ?? []).map((t) => t.name);
  const sessionProviders = (DI.getRegisteredTypes(SessionProvider) ?? []).map((t) => t.name);
  const registered = {
    PasswordService: DI.RootContainer.hasRegistered(contracts.PasswordService),
    TotpService: DI.RootContainer.hasRegistered('TotpService'),
    TokenService: DI.RootContainer.hasRegistered(contracts.TokenService),
    KeyRegistry: DI.RootContainer.hasRegistered(contracts.KeyRegistry),
    CredentialAdminRule: authnHooks.credentialAdminRuleRegistered(DI.RootContainer),
  };

  await app.dispose();
  console.log(JSON.stringify({ bootstrappers, sessionProviders, registered, routes, controllers, anonymous, login: login.status, whoami: whoami.status, session, touched, control }));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
