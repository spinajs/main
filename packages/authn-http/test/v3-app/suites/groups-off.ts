import { expect } from 'chai';
import { request } from 'node:http';
import { Container, DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { RouteIndex } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';
import { ImpersonationGuard, PrincipalFactory, RoleSource } from '@spinajs/authn/contracts';

import { ImpersonationGuardRegistered, RoleSourceRegistered } from '../../../src/v3/index.js';
import { Client, appOrigin, appPort, clearLog, cookieName, logLines, loggedIn, seedUser } from '../app.js';

interface RawAnswer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** One request as sent on the wire, the answer as received: no client library between the test and the bytes. */
function raw(method: string, path: string, cookie: string | null): Promise<RawAnswer> {
  const headers: Record<string, string> = { Accept: 'application/json', Origin: appOrigin() };
  if (cookie !== null) headers.Cookie = `${cookieName()}=${encodeURIComponent(cookie)}`;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') headers['Content-Type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const req = request({ host: 'localhost', port: appPort(), method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(headers['Content-Type'] ? '{}' : undefined);
  });
}

// Values that differ between any two requests, whatever they ask for.
const PER_REQUEST = ['date', 'x-request-id', 'x-response-time', 'server-timing', 'traceparent'];

/**
 * The answer with the request's own path replaced, so answers to two paths of one length compare byte for byte. The
 * ETag hashes the body, path included, so only its presence compares.
 */
function shape(a: RawAnswer, path: string): string {
  const headers = Object.entries(a.headers)
    .filter(([k]) => !PER_REQUEST.includes(k))
    .map(([k, v]) => [k, k === 'etag' ? '<etag>' : v])
    .sort(([x], [y]) => String(x).localeCompare(String(y)));
  return JSON.stringify({ status: a.status, headers: Object.fromEntries(headers), body: a.body.split(path).join('<path>') });
}

/** A path of the same length as `path` that no route serves. */
const unknownLike = (path: string): string => path.replace(/[a-z]/g, 'q');

/** Every method a client may send; HEAD and OPTIONS are answered by Express itself when a route matches the path. */
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

/** A path of each group switched off in this app. */
const OFF_PATHS = [
  '/auth/active-role',
  '/auth/impersonate',
  '/.well-known/jwks.json',
  '/user/tokens',
  '/user/keys',
  '/auth/password/policy',
  '/auth/register',
  '/auth/code/request',
  '/auth/verify',
  '/user/mfa',
  '/auth/passkeys/login',
  '/authn/admin/users/00000000-0000-4000-8000-000000000000/password-reset',
];

export function groupsOffSuite(): void {
  it('without a RoleSource the role switch routes answer 404, also to a session', async () => {
    const anonymous = new Client();
    const session = await loggedIn(await seedUser());
    for (const c of [anonymous, session]) {
      expect((await c.get('/auth/active-role')).status).to.eq(404);
      expect((await c.post('/auth/active-role', { role: 'editor' })).status).to.eq(404);
    }
  });

  it('without an ImpersonationGuard the impersonation routes answer 404, also to a session', async () => {
    const anonymous = new Client();
    const session = await loggedIn(await seedUser());
    for (const c of [anonymous, session]) {
      expect((await c.get('/auth/impersonate')).status).to.eq(404);
      expect((await c.post('/auth/impersonate', { target: 'x' })).status).to.eq(404);
      expect((await c.del('/auth/impersonate')).status).to.eq(404);
    }
  });

  it('a route of a switched-off group answers every method byte for byte as a path no route serves, also to a session', async () => {
    const routes = DI.get(RouteIndex)!;
    const session = await loggedIn(await seedUser());
    const differences: string[] = [];
    for (const path of OFF_PATHS) {
      expect(routes.match('GET', path) ?? routes.match('POST', path), `${path} is mounted`).to.not.eq(undefined);
      const unknown = unknownLike(path);
      expect(
        METHODS.map((m) => routes.match(m, unknown)),
        `${unknown} is served by no route`,
      ).to.deep.eq(METHODS.map(() => undefined));
      for (const cookie of [null, session.cookie]) {
        for (const method of METHODS) {
          const off = shape(await raw(method, path, cookie), path);
          const none = shape(await raw(method, unknown, cookie), unknown);
          if (off !== none) differences.push(`${method} ${path} ${cookie === null ? 'anonymous' : 'with a session'}\n  off:  ${off}\n  none: ${none}`);
        }
      }
    }
    expect(differences.join('\n')).to.eq('');
  });

  it('the answer of a switched-off group names neither the group nor its service, in the reply or in the log', async () => {
    for (const path of OFF_PATHS) {
      for (const method of METHODS) {
        clearLog();
        const off = await raw(method, path, null);
        const said = [off.body, JSON.stringify(off.headers), ...logLines()].join('\n');
        expect(said, `${method} ${path}`).to.not.match(/RoleSource|PrincipalFactory|ImpersonationGuard|role switch|impersonation is off|not_found/);
      }
    }
  });

  it('the group policies ask the container they resolve from, and stay closed until every service they need is there', async () => {
    const route = {} as IRoute;
    const ctrl = {} as IController;
    const req = { storage: {} } as unknown as Request;
    // The role switch builds the caller's principal, so it needs a PrincipalFactory beside the RoleSource.
    for (const [Policy, hooks] of [
      [RoleSourceRegistered, [RoleSource, PrincipalFactory]],
      [ImpersonationGuardRegistered, [ImpersonationGuard]],
    ] as const) {
      const p = new Policy();
      expect(p.isEnabled(route, ctrl)).to.eq(true);
      let container: IContainer = new Container();
      for (const Hook of hooks) {
        (p as unknown as { Container: unknown }).Container = container;
        await p.execute(req, route, ctrl).then(
          () => expect.fail(`${Policy.name} passed without a ${Hook.name}`),
          (e: { constructor: { name: string } }) => expect(e.constructor.name).to.eq('ResourceNotFound'),
        );
        container = container.child();
        container.register({ [`Stub${Hook.name}`]: () => ({}) }[`Stub${Hook.name}`]).as(Hook as never);
      }
      (p as unknown as { Container: unknown }).Container = container;
      await p.execute(req, route, ctrl);
    }
  });
}

/** Run once RoleSource and ImpersonationGuard are registered: the groups answer with their routes again. */
export function groupsOnSuite(): void {
  it('a route of a group that is on answers with its own policies, and OPTIONS lists its methods', async () => {
    for (const path of ['/auth/active-role', '/auth/impersonate']) {
      const get = await raw('GET', path, null);
      expect([get.status, (JSON.parse(get.body) as { error?: unknown }).error], `GET ${path}`).to.deep.eq([401, 'unauthenticated']);
      const options = await raw('OPTIONS', path, null);
      expect([options.status, options.headers.allow], `OPTIONS ${path}`).to.deep.eq([200, path === '/auth/impersonate' ? 'DELETE, GET, HEAD, POST' : 'GET, HEAD, POST']);
    }
  });
}
