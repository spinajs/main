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

/** The answer with the request's own path replaced and `without` headers left out, as one comparable string. */
function shape(a: RawAnswer, path: string, without: readonly string[] = []): string {
  const headers = Object.entries(a.headers)
    .filter(([k]) => !PER_REQUEST.includes(k) && !without.includes(k))
    .map(([k, v]) => [k, k === 'etag' ? '<etag>' : v])
    .sort(([x], [y]) => String(x).localeCompare(String(y)));
  return JSON.stringify({ status: a.status, headers: Object.fromEntries(headers), body: a.body.split(path).join('<path>') });
}

/** A path of the same length as `path` that no route serves. */
const unknownLike = (path: string): string => path.replace(/[a-z]/g, 'q');

/** Every method a client may send. */
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

// Sorted, as http sorts the Allow list of a 405.
const ROUTE_METHODS = ['DELETE', 'GET', 'HEAD', 'PATCH', 'POST', 'PUT'];

/** The methods the routes of `path` serve (GET routes serve HEAD), and the route pattern they are mounted at. */
function routesOf(path: string): { methods: string[]; pattern: string } {
  const index = DI.get(RouteIndex)!;
  const methods = ROUTE_METHODS.filter((m) => index.match(m, path) !== undefined);
  const name = index.match(methods[0], path)!.path;
  return { methods, pattern: name.slice(name.indexOf(' ') + 1) };
}

const who = (cookie: string | null): string => (cookie === null ? 'anonymous' : 'with a session');

/** The `instance` member a problem body carries for the route pattern, as http writes it. */
const instanceMember = (pattern: string): string => `,"instance":${JSON.stringify(pattern)}`;

/** The groups that this app switches on later, and their answers to methods their routes do not serve while off. */
const SWITCHED_ON_LATER = ['/auth/active-role', '/auth/impersonate'];
const wrongMethodAnswers = new Map<string, string>();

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

  it("a switched-off route answers its own methods as a path no route serves, but for the route pattern in `instance`, also to a session", async () => {
    const index = DI.get(RouteIndex)!;
    const session = await loggedIn(await seedUser());
    const differences: string[] = [];
    for (const path of OFF_PATHS) {
      const { methods, pattern } = routesOf(path);
      const unknown = unknownLike(path);
      expect(
        METHODS.map((m) => index.match(m, unknown)),
        `${unknown} is served by no route`,
      ).to.deep.eq(METHODS.map(() => undefined));
      for (const cookie of [null, session.cookie]) {
        for (const method of methods) {
          const offAnswer = await raw(method, path, cookie);
          const noneAnswer = await raw(method, unknown, cookie);
          // The ETag and the length follow the body, which differs by the instance member alone.
          const off = shape({ ...offAnswer, body: offAnswer.body.replace(instanceMember(pattern), '') }, path, ['content-length', 'etag']);
          const none = shape(noneAnswer, unknown, ['content-length', 'etag']);
          const longer = Number(offAnswer.headers['content-length']) - Number(noneAnswer.headers['content-length']);
          if (off !== none || longer !== Buffer.byteLength(instanceMember(pattern)) || (method !== 'HEAD' && !offAnswer.body.includes(instanceMember(pattern)))) {
            differences.push(`${method} ${path} ${who(cookie)}\n  off:  ${shape(offAnswer, path)}\n  none: ${shape(noneAnswer, unknown)}`);
          }
        }
      }
    }
    expect(differences.join('\n')).to.eq('');
  });

  it("a switched-off route answers the methods its routes do not serve with the 405 and Allow of its route, and OPTIONS with Express's 200 and Allow", async () => {
    const session = await loggedIn(await seedUser());
    const differences: string[] = [];
    for (const path of OFF_PATHS) {
      const { methods, pattern } = routesOf(path);
      for (const cookie of [null, session.cookie]) {
        for (const method of METHODS.filter((m) => !methods.includes(m))) {
          const off = await raw(method, path, cookie);
          if (SWITCHED_ON_LATER.includes(path)) wrongMethodAnswers.set(`${method} ${path} ${who(cookie)}`, shape(off, path));
          if (method === 'OPTIONS') {
            const got = { status: off.status, allow: off.headers.allow, body: off.body };
            const want = { status: 200, allow: methods.join(', '), body: methods.join(', ') };
            if (JSON.stringify(got) !== JSON.stringify(want)) differences.push(`${method} ${path} ${who(cookie)}: ${JSON.stringify(got)}`);
            continue;
          }
          // A HEAD answer has no body to read the title and instance from.
          const body = method === 'HEAD' ? {} : (JSON.parse(off.body) as Record<string, unknown>);
          const got = { status: off.status, allow: off.headers.allow, title: body.title, instance: body.instance };
          const want = { status: 405, allow: methods.join(', '), ...(method === 'HEAD' ? {} : { title: 'Method Not Allowed', instance: pattern }) };
          if (JSON.stringify(got) !== JSON.stringify(want)) differences.push(`${method} ${path} ${who(cookie)}: ${JSON.stringify(got)}`);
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
  it('a route of a group that is on answers with its own policies', async () => {
    for (const path of SWITCHED_ON_LATER) {
      const get = await raw('GET', path, null);
      expect([get.status, (JSON.parse(get.body) as { error?: unknown }).error], `GET ${path}`).to.deep.eq([401, 'unauthenticated']);
    }
  });

  it('the methods its routes do not serve, OPTIONS included, answer as they did while the group was off', async () => {
    expect(wrongMethodAnswers.size, 'the answers recorded while the groups were off').to.be.greaterThan(0);
    const session = await loggedIn(await seedUser());
    const differences: string[] = [];
    for (const [key, off] of wrongMethodAnswers) {
      const [method, path, ...rest] = key.split(' ');
      const on = shape(await raw(method, path, rest.join(' ') === 'anonymous' ? null : session.cookie), path);
      if (on !== off) differences.push(`${key}\n  off: ${off}\n  on:  ${on}`);
    }
    expect(differences.join('\n')).to.eq('');
  });
}
