import 'mocha';
import { expect } from 'chai';
import { InvalidOperation } from '@spinajs/exceptions';

import { TenantDataPart, assertDeletingTenant, runInTenant, sweepTenantPart } from '../src/index.js';
import type { TenantDataPartContext, TenantExportWriter } from '../src/index.js';

class Plain extends TenantDataPart {
  public purges = 0;
  public readonly name = 'plain';
  public readonly order = 1;
  public readonly module = 'test:plain';

  public purge(): Promise<void> {
    this.purges += 1;
    return Promise.resolve();
  }
}

/** A store a writer keeps adding to: each sweep removes what is there and answers how many. */
class Counted extends TenantDataPart {
  public readonly name = 'counted';
  public readonly order = 2;
  public readonly module = 'test:counted';

  public rows: number;
  private readonly writes: number[];

  public constructor(rows: number, writes: number[]) {
    super();
    this.rows = rows;
    this.writes = writes;
  }

  public purge(): Promise<void> {
    this.rows = 0;
    return Promise.resolve();
  }

  public override sweep(): Promise<number> {
    const removed = this.rows;
    this.rows = this.writes.shift() ?? 0;
    return Promise.resolve(removed);
  }
}

const context: TenantDataPartContext = { tenant: { id: 'acme', slug: 'acme', name: 'Acme', state: 'suspended', domains: [], settings: {} }, keep: [] };
const writer: TenantExportWriter = { append: () => Promise.resolve(), write: () => Promise.resolve() };

describe('tenant data parts', () => {
  it('export nothing unless a part writes something', async () => {
    expect(await new Plain().export(context, { fs: 'exports', path: 'acme' }, writer)).to.eq(0);
  });

  it('remove data only of a deleting tenant, inside its scope', async () => {
    const deleting: TenantDataPartContext = { ...context, tenant: { ...context.tenant, state: 'deleting' } };
    const check = (tenant: string, ctx: TenantDataPartContext): Promise<unknown> =>
      runInTenant(tenant, () => Promise.resolve(assertDeletingTenant(ctx, 'the notes'))).then(
        () => undefined,
        (err: unknown) => err,
      );
    const suspended = await check('acme', context);
    expect(suspended).to.be.instanceOf(InvalidOperation).with.property('message', 'tenancy: the notes of tenant "acme" are removed only while it is deleting, inside its own scope');
    expect(() => assertDeletingTenant(deleting, 'the notes')).to.throw(InvalidOperation, 'inside its own scope');
    expect(await check('globex', deleting)).to.be.instanceOf(InvalidOperation);
    expect(await check('acme', deleting)).to.eq(undefined);
  });

  it('the final pass sweeps until a sweep removes nothing, and says when rows keep coming', async () => {
    // two rows written after the purge; the first sweep removes them, the second finds nothing
    expect(await sweepTenantPart(new Counted(2, []), context)).to.eq(0);
    // a writer adds one row after every sweep: after three sweeps it is still writing
    expect(await sweepTenantPart(new Counted(1, [1, 1, 1]), context)).to.eq(1);
    // a part that cannot count is purged once more and taken as swept
    const plain = new Plain();
    expect(await sweepTenantPart(plain, context)).to.eq(0);
    expect(plain.purges).to.eq(1);
  });
});
