import 'mocha';
import { expect } from 'chai';
import { authzChangeTag, authzDecisionTag, changeBusTags, readAuthzChangeTag } from '../src/index.js';

describe('authz tags on the message bus', () => {
  it('writes a change tag and a decision tag under authz:<domain>:, with * for no domain or one that is no domain name', () => {
    expect(authzChangeTag('fs', 'subject:user:alice')).to.eq('authz:fs:change:subject:user:alice');
    expect(authzDecisionTag('fs', 'scope:doc:1')).to.eq('authz:fs:scope:doc:1');
    expect(authzChangeTag(undefined, '*')).to.eq('authz:*:change:*');
    expect(authzDecisionTag('no:domain', '*')).to.eq('authz:*:*');
  });

  it('reads back the domain and the tag of a change tag, and of nothing else', () => {
    expect(readAuthzChangeTag('authz:fs:change:subject:user:alice')).to.deep.eq({ domain: 'fs', tag: 'subject:user:alice' });
    expect(readAuthzChangeTag('authz:fs:change:change:x')).to.deep.eq({ domain: 'fs', tag: 'change:x' });
    expect(readAuthzChangeTag('authz:*:change:')).to.deep.eq({ domain: undefined, tag: '' });
    for (const other of ['authz:fs:subject:user:alice', 'authz:fs:*', 'authz:fs', 'any:invoice', 'authz:a b:change:x', 'xauthz:fs:change:x']) {
      expect(readAuthzChangeTag(other), other).to.eq(undefined);
    }
  });

  it('gives a change its own tags, then the decision tags invalidationTags maps them to', () => {
    expect(changeBusTags({ domain: 'fs', tags: ['scope:doc:1', 'policy:p1'] })).to.deep.eq([
      'authz:fs:change:scope:doc:1',
      'authz:fs:change:policy:p1',
      'authz:fs:*',
      'authz:fs:scope:*',
      'authz:fs:scope:doc:1',
    ]);
  });

  it('sends a change past the tag caps as a change of every tag', () => {
    const many = Array.from({ length: 1001 }, (_, i) => `t${i}`);
    expect(changeBusTags({ tags: many })).to.deep.eq(['authz:*:change:*', 'authz:*:*']);
    expect(changeBusTags({ domain: 'fs', tags: ['x'.repeat(257)] })).to.deep.eq(['authz:fs:change:*', 'authz:fs:*']);
  });
});
