import 'mocha';
import { expect } from 'chai';
import { configurationViolations } from '@spinajs/testing';

import { AUDIT_CONFIGURATION_SCHEMA } from '../src/index.js';

const violations = (secret: string | null) => configurationViolations({ schemas: [AUDIT_CONFIGURATION_SCHEMA], config: { audit: { hashKey: { secret } } } });

describe('audit.hashKey.secret', () => {
  it('refuses a value whose protocol is not registered', async () => {
    expect(await violations('aws-secrets://prod/audit/hash-key-secret')).to.deep.eq(['audit.hashKey.secret']);
  });

  it('accepts a secret that holds :// further on, and null', async () => {
    expect(await violations('0123456789+abcdef/0123456789=://abcdef')).to.deep.eq([]);
    expect(await violations(null)).to.deep.eq([]);
  });
});
