import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { SCHEDULER_ACTIONS } from '@spinajs/scheduler';
import { createTestApp } from '@spinajs/testing';

import '../src/index.js';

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
