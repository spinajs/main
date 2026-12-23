import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { SCHEDULER_ACTIONS } from '@spinajs/scheduler';
import { createTestApp } from '@spinajs/testing';

import shipped from '../src/config/audit-scheduler.js';
import { AUDIT_SCHEDULER_CONFIGURATION_SCHEMA, AuditSchedulerConfigBootstrapper } from '../src/index.js';

const expect = chai.expect;

async function auditSchedulerOf(config: Record<string, unknown>): Promise<unknown> {
  const app = await createTestApp({ bootstrap: false, config });
  try {
    return app.config.get(['audit', 'scheduler']);
  } finally {
    await app.dispose();
  }
}

describe('audit-scheduler shipped config', function () {
  this.timeout(15000);

  it('holds the schema defaults, and passes the schema unchanged', async () => {
    expect(await auditSchedulerOf({})).to.deep.eq(shipped.audit.scheduler);
    expect(await auditSchedulerOf({ audit: shipped.audit })).to.deep.eq(shipped.audit.scheduler);
  });

  it('lists every scheduler action', () => {
    expect(shipped.audit.scheduler.actions).to.deep.eq([...SCHEDULER_ACTIONS]);
  });
});

describe('AuditSchedulerConfigBootstrapper', () => {
  const SCHEMAS = '__configurationSchema__';
  const schemas = (): object[] => DI.get(Array.ofType<object>(SCHEMAS)) ?? [];

  it('registers the schema again after the import-time registration is gone', () => {
    const saved = [...schemas()];
    DI.uncache(SCHEMAS);
    try {
      expect(schemas()).to.not.include(AUDIT_SCHEDULER_CONFIGURATION_SCHEMA);
      new AuditSchedulerConfigBootstrapper().bootstrap();
      expect(schemas()).to.include(AUDIT_SCHEDULER_CONFIGURATION_SCHEMA);
    } finally {
      DI.uncache(SCHEMAS);
      for (const other of saved) DI.register(other).asValue(SCHEMAS);
    }
  });
});
