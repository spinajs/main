import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { SCHEDULER_ACTIONS } from '@spinajs/scheduler';
import { createTestApp } from '@spinajs/testing';

import { AUDIT_SCHEDULER_CONFIGURATION_SCHEMA, AuditSchedulerConfigBootstrapper } from '../src/index.js';

const expect = chai.expect;

const DEFAULTS = {
  trail: 'default',
  actions: ['run', 'cancel', 'retry', 'retry-failed', 'pause', 'resume', 'error-status', 'prune'],
  runs: { events: ['finished', 'paused'], schedules: ['*'], exclude: ['audit.*'] },
};

async function auditSchedulerOf(config: Record<string, unknown>): Promise<unknown> {
  const app = await createTestApp({ bootstrap: false, config });
  try {
    return app.config.get(['audit', 'scheduler']);
  } finally {
    await app.dispose();
  }
}

describe('audit-scheduler configuration defaults', function () {
  this.timeout(15000);

  it('come from the schema and pass it unchanged', async () => {
    expect(await auditSchedulerOf({})).to.deep.eq(DEFAULTS);
    expect(await auditSchedulerOf({ audit: { scheduler: DEFAULTS } })).to.deep.eq(DEFAULTS);
  });

  it('list every scheduler action', () => {
    expect(DEFAULTS.actions).to.deep.eq([...SCHEDULER_ACTIONS]);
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
