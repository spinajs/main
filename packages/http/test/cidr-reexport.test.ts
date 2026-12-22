import 'mocha';
import { expect } from 'chai';
import { cidrMatcher as utilMatcher, parseCidr as utilParse } from '@spinajs/util';

import { cidrMatcher, parseCidr } from '../src/index.js';

describe('cidr re-export', () => {
  it('http exports the helpers of @spinajs/util', () => {
    expect(parseCidr).to.eq(utilParse);
    expect(cidrMatcher).to.eq(utilMatcher);
    expect(parseCidr('10.0.0.0/8')).to.deep.eq({ network: '10.0.0.0', prefix: 8, type: 'ipv4' });
  });
});
