import 'mocha';
import { expect } from 'chai';

import type { PolicyIR } from '@spinajs/authz-ir';

import { defaultAssertions, defineAssertions, verifyAssertions } from '../src/index.js';
import type { VerifyOptions } from '../src/index.js';
import { invoicesIR } from './fixtures/invoices.js';

const unavailable: VerifyOptions = { solver: () => Promise.resolve(undefined) };

function withTenantType(): PolicyIR {
  const ir = invoicesIR();
  ir.types.tenant = { relations: {}, permissions: {} };
  return ir;
}

function withTenantRule(): PolicyIR {
  const ir = invoicesIR();
  ir.types.tenant = { relations: { member: { allowed: ['user', 'tenant#member'], source: { kind: 'tuples', store: 'authz_assignment' }, setsWithin: ['tenant'] } }, permissions: {} };
  return ir;
}

describe('default assertions', () => {
  it('adds isolated(tenant, except public) when the policy states the tenant rule', () => {
    expect(defaultAssertions(withTenantRule(), defineAssertions(() => []))).to.deep.eq([{ kind: 'isolated', type: 'tenant', except: ['public'] }]);
  });

  it('adds nothing without the rule, without the type, or when the set states its own isolated(tenant)', () => {
    expect(defaultAssertions(withTenantType(), defineAssertions(() => []))).to.deep.eq([]);
    expect(defaultAssertions(invoicesIR(), defineAssertions(() => []))).to.deep.eq([]);
    const own = defineAssertions(({ isolated }) => [isolated('tenant', { except: ['role:support@$global'] })]);
    expect(defaultAssertions(withTenantRule(), own)).to.deep.eq([]);
    const otherType = defineAssertions(({ isolated }) => [isolated('invoice')]);
    expect(defaultAssertions(withTenantRule(), otherType)).to.deep.eq([{ kind: 'isolated', type: 'tenant', except: ['public'] }]);
  });

  it('runs the default after the set, unless defaults is false', async () => {
    const set = defineAssertions(({ implies }) => [implies('invoice:approve', 'invoice:read')]);
    expect((await verifyAssertions(withTenantRule(), set, unavailable)).map((r) => r.label)).to.deep.eq(['implies(invoice:approve, invoice:read)', 'isolated(tenant, except public)']);
    expect((await verifyAssertions(withTenantRule(), set, { ...unavailable, defaults: false })).map((r) => r.label)).to.deep.eq(['implies(invoice:approve, invoice:read)']);
    expect((await verifyAssertions(withTenantType(), set, unavailable)).map((r) => r.label)).to.deep.eq(['implies(invoice:approve, invoice:read)']);
  });
});
