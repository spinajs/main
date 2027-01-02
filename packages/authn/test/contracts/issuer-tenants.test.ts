import 'mocha';
import { expect } from 'chai';

import { OidcIssuerTenants, TENANT_ISSUER_PLACEHOLDER, isTenantId, tenantOfIssuer } from '../../src/contracts/index.js';

const TEMPLATE = 'https://login.microsoftonline.com/{tenantid}/v2.0';
const A = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const CONSUMER = '9188040d-6c67-4c5b-b112-36a304b66dad';
const issuerOf = (tid: string) => `https://login.microsoftonline.com/${tid}/v2.0`;

describe('authn contracts: issuer tenants', () => {
  it('isTenantId takes a lower-case GUID only', () => {
    expect(isTenantId(A)).to.eq(true);
    for (const v of [A.toUpperCase(), A.replace(/-/g, ''), `${A}x`, 'organizations', '', 42, null, undefined]) {
      expect(isTenantId(v), String(v)).to.eq(false);
    }
  });

  it('tenantOfIssuer answers the tid when iss is the template filled with it', () => {
    expect(TENANT_ISSUER_PLACEHOLDER).to.eq('{tenantid}');
    expect(tenantOfIssuer(TEMPLATE, { iss: issuerOf(A), tid: A })).to.eq(A);
  });

  it('tenantOfIssuer refuses an iss of another tenant, a missing or malformed tid, and a refused tid', () => {
    const B = '00000000-0000-4000-8000-000000000000';
    expect(tenantOfIssuer(TEMPLATE, { iss: issuerOf(B), tid: A })).to.eq(null);
    expect(tenantOfIssuer(TEMPLATE, { iss: issuerOf(A) })).to.eq(null);
    expect(tenantOfIssuer(TEMPLATE, { iss: issuerOf(A.toUpperCase()), tid: A.toUpperCase() })).to.eq(null);
    expect(tenantOfIssuer(TEMPLATE, { iss: TEMPLATE, tid: A })).to.eq(null);
    expect(tenantOfIssuer(TEMPLATE, { iss: issuerOf(CONSUMER), tid: CONSUMER }, [CONSUMER])).to.eq(null);
    expect(tenantOfIssuer(TEMPLATE, { iss: [issuerOf(A)], tid: A })).to.eq(null);
  });

  it('tenantOfIssuer refuses a template without exactly one placeholder', () => {
    expect(tenantOfIssuer(issuerOf(A), { iss: issuerOf(A), tid: A })).to.eq(null);
    expect(tenantOfIssuer('https://x/{tenantid}/{tenantid}', { iss: `https://x/${A}/${A}`, tid: A })).to.eq(null);
  });

  it('OidcIssuerTenants is an abstract port an app implements', async () => {
    class OnlyA extends OidcIssuerTenants {
      async allows(_provider: string, tid: string): Promise<boolean> {
        return tid === A;
      }
    }
    expect(await new OnlyA().allows('corp', A)).to.eq(true);
    expect(await new OnlyA().allows('corp', CONSUMER)).to.eq(false);
  });
});
