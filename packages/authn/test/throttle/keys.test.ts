import { expect } from 'chai';
import 'mocha';
import type { IContainer } from '@spinajs/di';

import { MemoryAuthnThrottle } from '../../src/index.js';
import type { AuthnThrottle } from '../../src/index.js';
import { configuredChild, pinConfiguration } from '../behaviour/harness.js';

const ctx = (ip?: string) => ({ now: new Date(0), purpose: 'reauth' as const, ...(ip === undefined ? {} : { ip }) });
const ALICE = { type: 'user', id: 'u1' };

describe('keys of an AuthnThrottle', () => {
  const kids: IContainer[] = [];
  let throttle: AuthnThrottle;

  async function withPrefix(ipv6Prefix?: number): Promise<AuthnThrottle> {
    const child = await configuredChild(ipv6Prefix === undefined ? {} : { http: { throttle: { ipv6Prefix } } });
    kids.push(child);
    return pinConfiguration(new MemoryAuthnThrottle(), child);
  }

  before(async () => {
    throttle = await withPrefix();
  });

  after(async () => {
    for (const c of kids.splice(0)) await c.dispose();
  });

  it('ipKey masks an IPv6 address to the configured prefix, default 64, and is null without an address', async () => {
    expect(throttle.ipKey(ctx('192.0.2.1'))).to.deep.eq({ kind: 'ip', value: '192.0.2.1' });
    expect(throttle.ipKey(ctx('2001:db8::1'))).to.deep.eq({ kind: 'ip', value: '2001:db8::/64' });
    expect(throttle.ipKey(ctx('2001:db8::2'))).to.deep.eq(throttle.ipKey(ctx('2001:db8::1')));
    expect(throttle.ipKey(ctx('2001:db8:0:1::1'))).to.not.deep.eq(throttle.ipKey(ctx('2001:db8::1')));
    expect((await withPrefix(48)).ipKey(ctx('2001:db8::1'))).to.deep.eq({ kind: 'ip', value: '2001:db8::/48' });
    expect(throttle.ipKey(ctx())).to.eq(null);
    expect(throttle.ipKey(ctx(''))).to.eq(null);
  });

  it('identityKeys gives the account, account-ip and ip keys of one client', () => {
    expect(throttle.identityKeys(ALICE, ctx('10.0.0.1'))).to.deep.eq([
      { kind: 'account', value: 'u1' },
      { kind: 'account-ip', value: 'u1|10.0.0.1' },
      { kind: 'ip', value: '10.0.0.1' },
    ]);
    expect(throttle.identityKeys(ALICE, ctx('2001:db8::1'))[1]).to.deep.eq({ kind: 'account-ip', value: 'u1|2001:db8::/64' });
  });

  it('identityKeys without an address shares one account-ip bucket and has no ip key', () => {
    const keys = [{ kind: 'account', value: 'u1' }, { kind: 'account-ip', value: 'u1|' }];
    expect(throttle.identityKeys(ALICE, ctx())).to.deep.eq(keys);
    expect(throttle.identityKeys(ALICE, ctx(''))).to.deep.eq(keys);
  });
});
