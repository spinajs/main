import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';

import shipped from '../src/config/audit-authn.js';
import { AUDIT_AUTHN_CONFIGURATION_SCHEMA, AuditAuthnConfigBootstrapper } from '../src/index.js';

const expect = chai.expect;

describe('audit-authn shipped config', function () {
  this.timeout(15000);

  it('holds the schema defaults, and passes the schema unchanged', async () => {
    for (const config of [{}, { audit: shipped.audit }]) {
      const app = await createTestApp({ bootstrap: false, config });
      try {
        expect(app.config.get(['audit', 'authn'])).to.deep.eq(shipped.audit.authn);
      } finally {
        await app.dispose();
      }
    }
  });
});

describe('AuditAuthnConfigBootstrapper', () => {
  const SCHEMAS = '__configurationSchema__';
  const schemas = (): object[] => DI.get(Array.ofType<object>(SCHEMAS)) ?? [];

  it('registers the schema again after the import-time registration is gone', () => {
    const saved = [...schemas()];
    DI.uncache(SCHEMAS);
    try {
      expect(schemas()).to.not.include(AUDIT_AUTHN_CONFIGURATION_SCHEMA);
      new AuditAuthnConfigBootstrapper().bootstrap();
      expect(schemas()).to.include(AUDIT_AUTHN_CONFIGURATION_SCHEMA);
    } finally {
      DI.uncache(SCHEMAS);
      for (const other of saved) DI.register(other).asValue(SCHEMAS);
    }
  });
});
