import 'mocha';
import { expect } from 'chai';

import { tenantSchemaOf } from '../../src/index.js';

describe('tenantSchemaOf: fixed vectors', () => {
  it('keeps the schema name of an id that needs hashing, so existing tenant schemas stay found', () => {
    expect(tenantSchemaOf('acme-eu')).to.eq('th_acme_eu_1c5adebcd1efbb68');
    expect(tenantSchemaOf('Acme Corp')).to.eq('th_Acme Corp_a73cb4563ee2e72c');
    expect(tenantSchemaOf('tenant-ünï')).to.eq('th_tenant_ünï_c80044368314d6b3');
  });
});
