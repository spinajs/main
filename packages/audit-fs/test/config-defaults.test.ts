import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';

import shipped from '../src/config/audit-fs.js';
import { AUDIT_FS_CONFIGURATION_SCHEMA, AuditFsConfigBootstrapper } from '../src/index.js';

const expect = chai.expect;

async function auditFsOf(config: Record<string, unknown>): Promise<unknown> {
  const app = await createTestApp({ bootstrap: false, config });
  try {
    return app.config.get(['audit', 'fs']);
  } finally {
    await app.dispose();
  }
}

describe('audit-fs shipped config', function () {
  this.timeout(15000);

  it('holds the schema defaults, and passes the schema unchanged', async () => {
    expect(await auditFsOf({})).to.deep.eq(shipped.audit.fs);
    expect(await auditFsOf({ audit: shipped.audit })).to.deep.eq(shipped.audit.fs);
  });

  it("gives a listed provider the access ['read', 'share'] and no trail of its own", async () => {
    expect(await auditFsOf({ audit: { fs: { providers: { x: {} } } } })).to.deep.eq({ trail: 'default', providers: { x: { access: ['read', 'share'] } } });
  });
});

describe('AuditFsConfigBootstrapper', () => {
  const SCHEMAS = '__configurationSchema__';
  const schemas = (): object[] => DI.get(Array.ofType<object>(SCHEMAS)) ?? [];

  it('registers the schema again after the import-time registration is gone', () => {
    const saved = [...schemas()];
    DI.uncache(SCHEMAS);
    try {
      expect(schemas()).to.not.include(AUDIT_FS_CONFIGURATION_SCHEMA);
      new AuditFsConfigBootstrapper().bootstrap();
      expect(schemas()).to.include(AUDIT_FS_CONFIGURATION_SCHEMA);
    } finally {
      DI.uncache(SCHEMAS);
      for (const other of saved) DI.register(other).asValue(SCHEMAS);
    }
  });
});
