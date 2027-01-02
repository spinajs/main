import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Snapshot {
  AuthnService: string[];
  MfaPolicy: string[];
  AuthnThrottle: string[];
  CredentialExtractor: string[];
  AuthnPrincipalResolver: string[];
  ServerMiddleware: string[];
  RouteArgs: string[];
  /** Every registry key of the root container with the names registered under it. */
  registry: [string, string[]][];
}

interface Run {
  /** The files of this repository that importing the package root loads. */
  files: string[];
  loaded: Snapshot;
  afterExplicitCall: Snapshot;
  orders: { AuthnMiddleware: number };
  /** The files of the shipped cli dir, loaded before the first snapshot as the CLI's scan loads them. */
  cliFiles: string[];
}

// Plain JS for the child: the built package, loaded as an app loads it.
const ROUTE_ARG_NAMES = ['AuthnIdentityArg', 'AuthnSessionArg', 'AuthnSessionIdArg', 'AuthnSessionDataArg', 'AuthnRequiredSessionArg', 'AuthnPrincipalArg', 'AuthnRequestContextArg', 'AuthnReauthCredentialsArg'];

const BODY = `
  const ROUTE_ARGS = ${JSON.stringify(ROUTE_ARG_NAMES)};
  const names = (di, t) => (di.DI.getRegisteredTypes(t) ?? []).map((x) => x.name);
  const snap = (di, http, contracts, pkg) => ({
    AuthnService: names(di, contracts.AuthnService),
    MfaPolicy: names(di, contracts.MfaPolicy),
    AuthnThrottle: names(di, contracts.AuthnThrottle),
    CredentialExtractor: names(di, contracts.CredentialExtractor),
    AuthnPrincipalResolver: names(di, pkg.AuthnPrincipalResolver),
    ServerMiddleware: names(di, http.ServerMiddleware),
    RouteArgs: ROUTE_ARGS.filter((n) => di.DI.RootContainer.hasRegistered(n)),
    registry: [...di.DI.RootContainer.Registry.registry].map(([k, v]) => [k, v.map((x) => x.name)]),
  });
  const loaded = snap(di, http, contracts, pkg);
  const orders = { AuthnMiddleware: new pkg.AuthnMiddleware().Order };
  await pkg.registerAuthnHttpV3();
  console.log(JSON.stringify({ loaded, afterExplicitCall: snap(di, http, contracts, pkg), orders, cliFiles, files }));
`;

const ESM = `
  const { registerHooks } = await import('node:module');
  const resolved = new Set();
  registerHooks({
    resolve(specifier, context, next) {
      const found = next(specifier, context);
      resolved.add(found.url);
      return found;
    },
  });
  const di = await import('@spinajs/di');
  const http = await import('@spinajs/http');
  const contracts = await import('@spinajs/authn/contracts');
  const pkg = await import('@spinajs/authn-http');
  const files = [...resolved].filter((url) => url.includes('/packages/'));
  const { readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const cliDir = join(process.cwd(), 'lib', 'cli');
  const cliFiles = readdirSync(cliDir).filter((f) => f.endsWith('.js'));
  for (const f of cliFiles) await import(pathToFileURL(join(cliDir, f)).href);
  ${BODY}
`;

// An app that never imports the barrel loads the package through its controller scan: a scanned 3.0 controller
// imports v3/index.js.
const SCAN_ENTRY = (entry: string) => `
  const di = await import('@spinajs/di');
  const http = await import('@spinajs/http');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  await import(pathToFileURL(join(process.cwd(), 'lib', ${JSON.stringify(entry)})).href);
  console.log(JSON.stringify((di.DI.getRegisteredTypes(http.ServerMiddleware) ?? []).map((t) => t.name)));
`;

// The cached objects stand in for the server Controllers constructs before its scan and the RealIp a socket server
// resolves when it starts; the real ones need a whole app configuration.
const LATE_LOAD = (serverFirst: boolean, realIpFirst = false) => `
  const di = await import('@spinajs/di');
  const http = await import('@spinajs/http');
  const { Log } = await import('@spinajs/log');
  const errors = [];
  class CapturingLog {
    constructor(name) { this.Name = name; }
    error(m) { errors.push(String(m)); }
    warn() {} info() {} debug() {} trace() {} success() {} fatal() {} security() {}
  }
  di.DI.register(CapturingLog).as(Log);
  if (${serverFirst}) di.DI.RootContainer.Cache.add(http.HttpServer, { standIn: true });
  if (${realIpFirst}) di.DI.RootContainer.Cache.add(http.RealIp, { standIn: true });
  await import('@spinajs/authn-http');
  console.log(JSON.stringify(errors));
`;

function run<T = Run>(body: string): T {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: PKG_ROOT, encoding: 'utf8', env });
  expect(r.status, r.stderr).to.eq(0);
  const lines = r.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]) as T;
}

const count = (list: string[], name: string) => list.filter((n) => n === name).length;

describe('the authn layer is switched on when the package loads', function () {
  this.timeout(120000);

  describe('by importing it', () => {
    let r: Run;

    before(() => {
      r = run(ESM);
    });

    it('importing the package registers the authn services, AuthnMiddleware once, the extractors, resolvers and route args', () => {
      expect(r.cliFiles, 'the shipped cli dir').to.include('AuthnCheckConfig.js');
      expect(r.loaded.AuthnService).to.include('DefaultAuthnService');
      expect(r.loaded.MfaPolicy).to.include('DefaultMfaPolicy');
      expect(r.loaded.AuthnThrottle).to.include('MemoryAuthnThrottle');
      expect(r.loaded.CredentialExtractor).to.have.members(['HttpSignatureExtractor', 'AuthorizationBearerExtractor', 'ApiKeyHeaderExtractor']);
      expect(r.loaded.AuthnPrincipalResolver).to.have.members(['KeyPrincipalResolver', 'TokenPrincipalResolver', 'SessionPrincipalResolver']);
      expect(r.loaded.RouteArgs).to.deep.eq(ROUTE_ARG_NAMES);
      expect(count(r.loaded.ServerMiddleware, 'AuthnMiddleware'), 'AuthnMiddleware once').to.eq(1);
    });

    it('registerAuthnHttpV3() after the import adds nothing', () => {
      expect(r.afterExplicitCall).to.deep.eq(r.loaded);
    });

    it('AuthnMiddleware runs at order 5', () => {
      expect(r.orders).to.deep.eq({ AuthnMiddleware: 5 });
    });

    it('the import loads no controller, which the app scans, no @spinajs/users and not the root of @spinajs/authn-totp', () => {
      expect(r.files.some((url) => url.endsWith('/authn-http/lib/v3/register.js')), 'the files are collected').to.eq(true);
      expect(r.files.filter((url) => /\/authn-http\/lib\/v3\/controllers\/|\/users\/lib\/|\/authn-totp\/lib\/index\.js$/.test(url))).to.deep.eq([]);
    });
  });

  it('loading only v3/index.js, as the controller scan does, registers AuthnMiddleware once', () => {
    const middlewares = run<string[]>(SCAN_ENTRY('v3/index.js'));
    expect(count(middlewares, 'AuthnMiddleware')).to.eq(1);
  });

  it('loaded after HttpServer was resolved (too late to join its middlewares), it logs an error naming the fix', () => {
    const errors = run<string[]>(LATE_LOAD(true));
    expect(errors).to.have.length(1);
    expect(errors[0]).to.include('import @spinajs/authn-http before resolving Controllers or HttpServer');
    expect(run<string[]>(LATE_LOAD(false)), 'loaded before the server').to.deep.eq([]);
  });

  it('loaded after RealIp was resolved (a socket server started first), it logs an error naming the fix', () => {
    const errors = run<string[]>(LATE_LOAD(false, true));
    expect(errors).to.have.length(1);
    expect(errors[0]).to.include('RealIp was resolved').and.include('import @spinajs/authn-http before the socket server starts');
  });
});
