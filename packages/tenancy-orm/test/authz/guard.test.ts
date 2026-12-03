import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { AuthzConfigError, runWithPrincipal } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';

import '../../src/authz/index.js';
import { everywhere, inTenant } from '../support/scope.js';
import { Contract } from './support/models.js';
import { authzStack, person } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('a load by key of a tenant model that is an @AccessResource', function () {
  this.timeout(60000);
  const alice = person('alice');
  // The builder is made here and awaited inside: what this file proves is the run-time guard, which runs on the await.
  const asAlice = <T>(build: () => PromiseLike<T>): Promise<T> => runWithPrincipal(alice, async () => await build());

  before(async () => {
    await authzStack();
    // Two rows in acme: a negated group that slipped through would read the one it does not name.
    await everywhere(() =>
      Contract.insert([
        { Id: 1, tenant_id: 'acme', title: 'one' },
        { Id: 2, tenant_id: 'globex', title: 'two' },
        { Id: 3, tenant_id: 'acme', title: 'three' },
      ]),
    );
  });

  beforeEach(() => testHost.config().set(['process', 'env', 'APP_ENV'], 'test'));
  afterEach(() => testHost.config().unset(['process', 'env', 'APP_ENV']));

  it('passes the guard inside a tenant', async () => {
    const row = await inTenant('acme', () => asAlice(() => Contract.where('Id', 1).first()));
    expect(row?.title).to.eq('one');
  });

  it('finds nothing of another tenant and still refuses a wider select', async () => {
    expect(await inTenant('acme', () => asAlice(() => Contract.where('Id', 2).first()))).to.eq(undefined);
    await expect(inTenant('acme', () => asAlice(() => Contract.where('Id', 1).orWhere('title', 'two')))).to.be.rejectedWith(AuthzConfigError);
  });

  it('keeps the bare shape in the all-tenants scope', async () => {
    const row = await everywhere(() => asAlice(() => Contract.where('Id', 2).first()));
    expect(row?.tenant_id).to.eq('globex');
  });

  // confine() leaves a statement that already has its shape alone, so the guard sees the caller's own negated group.
  it('refuses a negated group the caller confined by hand', async () => {
    const outcome = await inTenant('acme', () =>
      asAlice(() =>
        Contract.query()
          .whereNot(function () {
            this.where('Id', 1);
          })
          .where('tenant_id', 'acme'),
      ),
    ).then(
      (rows) => rows.map((c) => c.Id),
      (e: unknown) => e,
    );
    expect(outcome).to.be.instanceOf(AuthzConfigError);
  });
});
