import 'mocha';
import { expect } from 'chai';
import type { AdminContext, AuthzAdminQuery } from '@spinajs/authz';
import { fixtureDsl, userPrincipal } from '@spinajs/authz-testing';
import type { BehaviourHarness, HarnessSession, World } from '@spinajs/authz-testing';
import { RbacAdminReader } from '../../authz-rbac/src/index.js';

import { adminHttpHarness, send } from './support/admin-http.js';
import type { RawRequest } from './support/admin-http.js';

const { assignment, combine, ref, role } = fixtureDsl;

const O1 = ref('org', 'o1');
const P1 = ref('project', 'p1');

const TYPES = ['org', 'project'];
const MANAGE = ['authz:assignments.manage', 'authz:links.manage', 'authz:rules.manage', 'authz:policies.manage'];
const READ = ['authz:assignments.read', 'authz:links.read', 'authz:rules.read', 'authz:policies.read', 'authz:holders.read'];

const root = userPrincipal('root');

const world: World = {
  now: new Date('2026-01-01T00:00:00.000Z'),
  permissions: ['file:read', 'file:edit', ...MANAGE, ...READ].map((name) => ({ name, types: TYPES })),
  principals: { root },
  scopes: [{ nodes: [{ ref: P1, parent: O1 }] }],
  combine: combine('deny-overrides', 'rbac'),
  rbac: {
    ladders: [{ name: 'project', roles: ['viewer', 'editor'] }],
    roles: [role('viewer', ['file:read'], { ladder: 'project' }), role('editor', ['file:read', 'file:edit'], { ladder: 'project' }), role('superuser', ['file:read', 'file:edit', ...MANAGE, ...READ])],
    assignments: [assignment('r1', root, 'superuser'), assignment('r2', root, 'editor')],
  },
};

interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly rows: readonly { readonly id: string; readonly subject: { readonly id: string } }[];
  /** The `rel="next"` target. */
  readonly next?: string;
  readonly body: {
    readonly results: readonly { readonly id: string }[];
    readonly error: { readonly code: string; readonly field?: string };
  };
}

const target = (link: string | undefined, rel: string): string | undefined => new RegExp(`<([^>]+)>; rel="${rel}"`).exec(link ?? '')?.[1];
const cursorOf = (answer: Answer): string | null => new URL(answer.next ?? '', 'http://app.test').searchParams.get('after');

async function call(method: RawRequest['method'], path: string, body?: unknown): Promise<Answer> {
  const res = await send({ method, path, as: root, ...(body === undefined ? {} : { body }) });
  return { status: res.status, headers: res.headers, rows: Array.isArray(res.body) ? res.body : [], next: target(res.headers.link, 'next'), body: res.body };
}

const pad = (n: number): string => String(n).padStart(2, '0');
const users = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, i) => `u${pad(from + i)}`);
const subjects = (answer: Answer): string[] => answer.rows.map((i) => i.subject.id);
const itemIds = (answer: Answer): string[] => answer.rows.map((i) => i.id);

describe('authz-http-admin keyset pagination', function () {
  this.timeout(30000);

  let harness: BehaviourHarness;
  let session: HarnessSession | undefined;
  let caseNo = 0;

  before(async () => {
    harness = adminHttpHarness();
    await harness.beforeAll?.();
  });

  after(async () => {
    await harness.afterAll?.();
  });

  beforeEach(async function () {
    const title = this.currentTest?.fullTitle() ?? `case ${++caseNo}`;
    session = await harness.setup(world, { id: 'B43', part: 'keyset', case: title, title, facets: ['http', 'engine', 'rbac', 'admin'] });
  });

  afterEach(async () => {
    await session?.dispose();
    session = undefined;
  });

  const seed = async (from: number, to: number) => {
    const commands = users(from, to).map((id) => ({ kind: 'assignment.grant', subject: { type: 'user', id }, role: 'viewer', scope: P1 }));
    const res = await call('POST', '/authz/commands', { commands });
    expect(res.status, JSON.stringify(res.body)).to.equal(200);
  };

  const filter = 'scope=project:p1&role=viewer';

  async function pagesOf(base: string, limit: number): Promise<Answer[]> {
    const pages: Answer[] = [];
    let path: string | undefined = `${base}${base.includes('?') ? '&' : '?'}limit=${limit}`;
    while (path !== undefined) {
      const res: Answer = await call('GET', path);
      expect(res.status, JSON.stringify(res.body)).to.equal(200);
      pages.push(res);
      expect(pages.length, 'the cursor never ends').to.be.lessThan(20);
      path = res.next;
    }
    return pages;
  }

  describe('assignments', () => {
    it('returns every row once over three pages of 10 and gives no next on the last', async () => {
      await seed(0, 25);

      const pages = await pagesOf(`/authz/assignments?${filter}`, 10);

      expect(pages.map((p) => p.rows.length)).to.deep.equal([10, 10, 5]);
      expect(pages.flatMap(subjects)).to.deep.equal(users(0, 25));
      expect(pages.map((p) => typeof p.next)).to.deep.equal(['string', 'string', 'undefined']);
      expect(pages.every((p) => p.headers['x-total-count'] === '25')).to.equal(true);
    });

    it('links two pages by cursor without an offset', async () => {
      await seed(0, 25);

      const pages = await pagesOf(`/authz/assignments?${filter}`, 20);

      expect(pages.flatMap(subjects)).to.deep.equal(users(0, 25));
      expect(pages[0].headers.link).to.equal(`<${pages[0].next}>; rel="next"`);
      expect(pages[0].next).to.match(/&limit=20&after=[\w-]+$/);
      expect(pages[1].headers).to.not.have.property('link');
      for (const page of pages) expect(page.headers).to.not.have.property('content-range');
    });

    it('links two pages by offset with offset=0', async () => {
      await seed(0, 25);

      const pages = await pagesOf(`/authz/assignments?${filter}&offset=0`, 20);

      expect(pages.flatMap(subjects)).to.deep.equal(users(0, 25));
      expect(pages.map((p) => p.headers['content-range'])).to.deep.equal(['items 0-19/25', 'items 20-24/25']);
      expect(target(pages[0].headers.link, 'last')).to.equal(pages[0].next);
      expect(target(pages[1].headers.link, 'prev')).to.match(/&offset=0&limit=20$/);
      for (const page of pages) expect(page.headers.link).to.not.contain('after=');
    });

    it('gives no next on a last page that is exactly full', async () => {
      await seed(0, 4);

      const pages = await pagesOf(`/authz/assignments?${filter}`, 2);

      expect(pages.map((p) => p.rows.length)).to.deep.equal([2, 2]);
    });

    it('does not duplicate or skip rows when a row is added between page reads', async () => {
      await seed(0, 25);
      const base = `/authz/assignments?${filter}&limit=10`;
      const first = await call('GET', base);

      await seed(90, 91);
      const second = await call('GET', first.next!);
      const third = await call('GET', second.next!);

      expect([...subjects(first), ...subjects(second), ...subjects(third)]).to.deep.equal([...users(0, 25), 'u90']);
    });

    it('keeps offset paging working and answers no cursor for it', async () => {
      await seed(0, 25);

      const res = await call('GET', `/authz/assignments?${filter}&limit=10&offset=10`);

      expect(res.status).to.equal(200);
      expect(subjects(res)).to.deep.equal(users(10, 20));
      expect(res.headers).to.include({ 'x-total-count': '25', 'content-range': 'items 10-19/25' });
      expect(res.next).to.match(/&limit=10&offset=20$/);
    });

    it('answers 400 invalid_query for a cursor with an offset, an empty cursor and a cursor given twice', async () => {
      await seed(0, 25);
      const next = cursorOf(await call('GET', `/authz/assignments?${filter}&limit=10`));

      for (const q of [`after=${next}&offset=5`, 'after=', `after=${next}&after=${next}`]) {
        const res = await call('GET', `/authz/assignments?${filter}&limit=10&${q}`);
        expect(res.status, q).to.equal(400);
        expect(res.body.error, q).to.deep.include({ code: 'invalid_query', field: 'after' });
      }
    });

    it('answers 400 invalid_page for a cursor the store cannot read', async () => {
      await seed(0, 3);

      const res = await call('GET', `/authz/assignments?${filter}&limit=10&after=${Buffer.from('nope', 'utf8').toString('base64url')}`);

      expect(res.status).to.equal(400);
      expect(res.body.error).to.deep.include({ code: 'invalid_page', field: 'page.after' });
    });
  });

  describe('links', () => {
    it('pages 12 links once each, in creation order', async () => {
      const created: string[] = [];
      for (let i = 0; i < 12; i++) {
        const res = await call('POST', '/authz/links', { scope: P1, role: 'viewer' });
        expect(res.status, JSON.stringify(res.body)).to.equal(200);
        created.push(res.body.results[0].id);
      }

      const pages = await pagesOf('/authz/links?scope=project:p1', 5);

      expect(pages.map((p) => p.rows.length)).to.deep.equal([5, 5, 2]);
      expect(pages.flatMap(itemIds)).to.deep.equal(created);
      expect(pages[2].next).to.equal(undefined);
    });
  });

  describe('rules', () => {
    it('pages 7 rules once each', async () => {
      for (let i = 0; i < 7; i++) {
        const res = await call('PUT', `/authz/rules/r${pad(i)}`, { kind: 'threshold', scope: P1, permissions: ['file:edit'], minRole: 'editor' });
        expect(res.status, JSON.stringify(res.body)).to.equal(200);
      }

      const pages = await pagesOf('/authz/rules?scope=project:p1', 3);

      expect(pages.map((p) => p.rows.length)).to.deep.equal([3, 3, 1]);
      expect(pages.flatMap(itemIds)).to.deep.equal(Array.from({ length: 7 }, (_, i) => `r${pad(i)}`));
    });
  });

  describe('holders', () => {
    it('hands the cursor to the reader and answers its next', async () => {
      // The harness model is not an RbacModel, so the reader is stubbed: this tests the route, not the RBAC answer.
      const seen: AuthzAdminQuery[] = [];
      const original = Reflect.get(RbacAdminReader.prototype, 'list');
      RbacAdminReader.prototype.list = async function (this: RbacAdminReader, q: AuthzAdminQuery, ctx: AdminContext) {
        if (q.kind !== 'holders') return original.call(this, q, ctx);
        seen.push(q);
        return { items: [{ subject: { type: 'user', id: 'root' }, via: [] }], total: 3, next: 'bmV4dA' };
      };
      try {
        const res = await call('GET', '/authz/holders?scope=project:p1&permission=file:edit&limit=10&after=abc');

        expect(res.status, JSON.stringify(res.body)).to.equal(200);
        expect(cursorOf(res)).to.equal('bmV4dA');
        expect(res.headers['x-total-count']).to.equal('3');
        expect(seen.map((q) => (q.kind === 'holders' ? q.page : undefined))).to.deep.equal([{ limit: 10, offset: 0, after: 'abc' }]);

        const both = await call('GET', '/authz/holders?scope=project:p1&permission=file:edit&after=abc&offset=1');
        expect(both.status).to.equal(400);
        expect(both.body.error).to.deep.include({ code: 'invalid_query', field: 'after' });
      } finally {
        RbacAdminReader.prototype.list = original;
      }
    });
  });

  describe('limit', () => {
    it('is refused by the query schema at 0, and above 100 for the holders', async () => {
      const holders = '/authz/holders?scope=project:p1&permission=file:edit';
      for (const path of ['/authz/assignments?limit=0', '/authz/links?limit=0', '/authz/rules?limit=0', '/authz/policies?limit=0', `${holders}&limit=0`, `${holders}&limit=101`]) {
        const res = await call('GET', path);
        expect(res.status, path).to.equal(400);
        expect(res.body.error, path).to.deep.include({ code: 'invalid_query', field: 'limit' });
      }
      expect((await call('GET', '/authz/assignments?limit=101')).status).to.equal(200);
    });
  });

  describe('policies', () => {
    it('refuses a cursor: the policy reader pages by offset only', async () => {
      const res = await call('GET', '/authz/policies?after=abc');

      expect(res.status).to.equal(400);
      expect(res.body.error).to.deep.include({ code: 'invalid_query', field: 'after' });
    });
  });
});
