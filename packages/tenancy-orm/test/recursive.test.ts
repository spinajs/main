import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { NotSupported } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { OrmDriver, QueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantRequired } from '@spinajs/tenancy';
import { confine } from '../src/confine.js';
import { TenantScopeMiddleware } from '../src/middleware.js';
import { bootApp } from './support/app.js';
import { Folder, Memo } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const names = (rows: ReadonlyArray<{ name: string }>): string[] => rows.map((row) => row.name).sort();

/** Every node of the trees under `roots`, roots included, as `@Recursive()` populates them. */
function flatten(roots: readonly Folder[]): string[] {
  const out: string[] = [];
  const walk = (node: Folder): void => {
    out.push(node.name);
    for (const child of node.Children ?? []) walk(child);
  };
  roots.forEach(walk);
  return out.sort();
}

describe('TenantScopeMiddleware, recursive queries', function () {
  this.timeout(30_000);

  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
    // t1: r1 -> c1 -> g1. t2: r2. Past the middlewares, which refuse a key of another tenant (td-07):
    // x2 of t2 under r1 of t1, and y1 of t1 under x2.
    await inTenant('t1', () => Folder.insert({ name: 'r1', parent_id: null }));
    const [r1] = await inTenant('t1', () => Folder.where('name', 'r1'));
    await inTenant('t1', () => Folder.insert({ name: 'c1', parent_id: r1.Id }));
    const [c1] = await inTenant('t1', () => Folder.where('name', 'c1'));
    await inTenant('t1', () => Folder.insert({ name: 'g1', parent_id: c1.Id }));
    await inTenant('t2', () => Folder.insert({ name: 'r2', parent_id: null }));
    await driver.execute(driver.insert().into('folder').values({ tenant_id: 't2', name: 'x2', parent_id: r1.Id }));
    const [x2] = await everywhere(() => Folder.where('name', 'x2'));
    await driver.execute(driver.insert().into('folder').values({ tenant_id: 't1', name: 'y1', parent_id: x2.Id }));

    // t1: m-root -> m-live, m-root -> m-deleted -> m-under-deleted, m-root -> m-archived -> m-under-archived.
    const stamp = new Date().toISOString();
    const memo = (Id: number, title: string, parent_id: number | null, DeletedAt: string | null = null, ArchivedAt: string | null = null) => ({ Id, tenant_id: 't1', title, parent_id, DeletedAt, ArchivedAt });
    await driver.execute(
      driver
        .insert()
        .into('memo')
        .values([memo(101, 'm-root', null), memo(102, 'm-live', 101), memo(103, 'm-deleted', 101, stamp), memo(104, 'm-under-deleted', 103), memo(105, 'm-archived', 101, null, stamp), memo(106, 'm-under-archived', 105)]),
    );
  });

  after(async () => {
    await app?.dispose();
  });

  it('walks only the rows of the tenant: a row of another tenant and the rows under it are not reached', async () => {
    expect(names(await inTenant('t1', () => Folder.where('name', 'r1').withRecursive('parent_id', 'Id')))).to.deep.eq(['c1', 'g1', 'r1']);
    // Anchored on every row of the tenant: y1 is t1's, an anchor of its own.
    expect(names(await inTenant('t1', () => Folder.query().withRecursive('parent_id', 'Id')))).to.include.members(['c1', 'g1', 'r1', 'y1']).and.not.include('x2');
  });

  it('confines the @Recursive() has-many populate the same way', async () => {
    const roots = await inTenant('t1', () => Folder.where('name', 'r1').populate('Children'));
    expect(flatten(roots)).to.deep.eq(['c1', 'g1', 'r1']);
  });

  it('confines a recursive select without a model', async () => {
    const rows = await inTenant('t1', () => driver.select<Array<{ name: string }>>().from('folder').where('name', 'r1').withRecursive('parent_id', 'Id'));
    expect(names(rows)).to.deep.eq(['c1', 'g1', 'r1']);
  });

  it('keeps the tenant condition in the walk when the caller wrote one of its own', async () => {
    const query = () =>
      Folder.where(function () {
        this.where('name', 'r1');
      })
        .where('tenant_id', 't1')
        .withRecursive('parent_id', 'Id');
    expect(names(await inTenant('t1', query))).to.deep.eq(['c1', 'g1', 'r1']);
  });

  it('keeps the soft-delete and archive filters in the walk', async () => {
    const titles = (await inTenant('t1', () => Memo.where('title', 'm-root').withRecursive('parent_id', 'Id'))).map((row) => row.title).sort();
    expect(titles).to.deep.eq(['m-live', 'm-root']);
  });

  it('puts the tenant condition into both members of the statement', () => {
    const query = Folder.where('name', 'r1').withRecursive('parent_id', 'Id');
    confine(query, 'tenant_id', 't1');
    const out = query.toDB();
    const { expression, bindings } = Array.isArray(out) ? out[0] : out;
    expect(expression).to.contain('WHERE `$recursive$`.`tenant_id` = ?');
    expect(bindings).to.deep.eq(['r1', 't1', 't1']);
  });

  it('walks every tenant across tenants, and needs a scope', async () => {
    expect(names(await everywhere(() => Folder.where('name', 'r1').withRecursive('parent_id', 'Id')))).to.deep.eq(['c1', 'g1', 'r1', 'x2', 'y1']);
    await expect(Promise.resolve(Folder.where('name', 'r1').withRecursive('parent_id', 'Id'))).to.be.rejectedWith(TenantRequired);
  });

  it('confines a recursive select compiled into another statement', async () => {
    const [r1] = await inTenant('t1', () => Folder.where('name', 'r1'));
    // x2 (t2) and y1 under it are in r1's tree only when the walk is not confined.
    const tree = Folder.query().select('Id').where('Id', r1.Id).withRecursive('parent_id', 'Id');
    expect(names(await inTenant('t1', () => Folder.query().whereIn('Id', tree)))).to.deep.eq(['c1', 'g1', 'r1']);
    const modelless = driver.select().from('folder').select('Id').where('Id', r1.Id).withRecursive('parent_id', 'Id');
    expect(names(await inTenant('t1', () => Folder.query().whereIn('Id', modelless)))).to.deep.eq(['c1', 'g1', 'r1']);
  });

  it('confines a recursive select inside whereExist() and inside the whereIn() of an update', async () => {
    const middleware = new TenantScopeMiddleware();
    const tree = () => driver.select().from('folder').select('Id').where('name', 'r1').withRecursive('parent_id', 'Id');
    const sqlOf = async (query: QueryBuilder): Promise<string> => {
      await inTenant('t1', async () => await middleware.beforeQueryExecution(query));
      const out = query.toDB();
      return (Array.isArray(out) ? out[0] : out).expression ?? '';
    };
    const exists = await sqlOf(driver.select().from('folder').whereExist(tree()));
    const update = await sqlOf(driver.update().in('folder').update({ name: 'n' }).whereIn('Id', tree()));
    for (const expression of [exists, update]) expect(expression).to.contain('WHERE `$recursive$`.`tenant_id` = ?');
  });

  it('keeps a row filter joined by OR inside the caller group, where it cannot widen past the tenant', () => {
    const query = Folder.where('name', 'r1').orWhere('name', 'x2');
    const ored = query.Statements.at(-1);
    if (ored === undefined) throw new Error('orWhere() added no statement');
    ored.RowFilter = true;
    confine(query, 'tenant_id', 't1', Folder);
    const out = query.toDB();
    expect((Array.isArray(out) ? out[0] : out).expression).to.contain('WHERE ( `name` = ? OR `name` = ? ) AND `tenant_id` = ?');
  });

  it('leaves a @Recursive() to-one relation to the ORM, which refuses it', async () => {
    await expect(inTenant('t1', () => Folder.where('name', 'r1').populate('Parent'))).to.be.rejectedWith(NotSupported, '@Recursive() is supported on a has-many relation only: Parent of Folder');
  });
});
