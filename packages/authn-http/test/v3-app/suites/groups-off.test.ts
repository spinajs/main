import 'mocha';
import { expect } from 'chai';
import { request } from 'node:http';
import { DI } from '@spinajs/di';
import { RouteIndex } from '@spinajs/http';
import { IdentityRegistrar } from '@spinajs/authn/contracts';

import { Client, appOrigin, appPort, bind, clearLog, cookieName, logLines, loggedIn, seedUser, startApp, stopApp } from '../app.js';

interface RawAnswer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** One request as sent on the wire, the answer as received: no client library between the test and the bytes. */
function raw(method: string, path: string, cookie: string | null): Promise<RawAnswer> {
  const headers: Record<string, string> = { Accept: 'application/json', Origin: appOrigin() };
  if (cookie !== null) headers.Cookie = `${cookieName()}=${encodeURIComponent(cookie)}`;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': '2' });
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: appPort(), method, path, headers }, (res) => {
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

/** The answer with the request's own path replaced, as one comparable string. */
function shape(a: RawAnswer, path: string): string {
  const headers = Object.entries(a.headers)
    .filter(([k]) => !PER_REQUEST.includes(k))
    .map(([k, v]) => [k, k === 'etag' ? '<etag>' : v])
    .sort(([x], [y]) => String(x).localeCompare(String(y)));
  return JSON.stringify({ status: a.status, headers: Object.fromEntries(headers), body: a.body.split(path).join('<path>') });
}

/** A path of the same length as `path` that no route serves. */
const unknownLike = (path: string): string => path.replace(/[a-z]/g, 'q');

/** Every method a client may send. */
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

/** The groups that RoleSource and ImpersonationGuard switch on. */
const ROLE_PATHS = ['/auth/active-role', '/auth/impersonate'];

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

// Has to run before behaviour/, whose packages register on import for the whole process and switch these groups on.
describe('account route groups without their service', function () {
  this.timeout(60000);

  before(() => startApp({ roleRoutes: false }));
  after(stopApp);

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

  it('a path of a switched-off group answers every method as a path no route serves, also to a session', async () => {
    const index = DI.get(RouteIndex)!;
    const session = await loggedIn(await seedUser());
    const differences: string[] = [];
    for (const path of OFF_PATHS) {
      const unknown = unknownLike(path);
      for (const method of METHODS) {
        expect([index.match(method, path), index.match(method, unknown)], `${method} ${path} has no route`).to.deep.eq([undefined, undefined]);
        for (const cookie of [null, session.cookie]) {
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
        expect(said, `${method} ${path}`).to.not.match(/RoleSource|PrincipalFactory|ImpersonationGuard|role switch|impersonation is off|routes? (is|are) off|not_found/);
      }
    }
  });
});

describe('account route groups with their service', function () {
  this.timeout(60000);

  before(() => startApp());
  after(stopApp);

  it('a route of a group that is on answers with its own policies', async () => {
    for (const path of ROLE_PATHS) {
      const get = await raw('GET', path, null);
      expect(get.status, `GET ${path}`).to.eq(401);
      expect(JSON.parse(get.body), `GET ${path}`).to.have.property('error', 'unauthenticated');
    }
  });
});

/** The factory of the registrar gives none, as that of users does while registration is off. */
describe('registration switched off', function () {
  this.timeout(60000);

  before(() => startApp({ register: (c) => bind(c, IdentityRegistrar, 'V3AppIdentityRegistrar', () => null) }));
  after(stopApp);

  it('/auth/register answers the 404 of a path no route serves, but for the route in `instance`, and another method 405, also to a session', async () => {
    const path = '/auth/register';
    const session = await loggedIn(await seedUser());
    for (const cookie of [null, session.cookie]) {
      const off = await raw('POST', path, cookie);
      const none = await raw('POST', unknownLike(path), cookie);
      const { instance, ...problem } = JSON.parse(off.body) as Record<string, unknown>;
      expect([off.status, instance]).to.deep.eq([404, path]);
      expect({ status: none.status, problem: JSON.parse(none.body) as unknown }).to.deep.eq({ status: 404, problem });

      const wrongMethod = await raw('GET', path, cookie);
      expect([wrongMethod.status, wrongMethod.headers.allow]).to.deep.eq([405, 'POST']);
    }
  });
});
