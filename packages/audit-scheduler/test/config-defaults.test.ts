import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { SCHEDULER_ACTIONS } from '@spinajs/scheduler';
import { createTestApp } from '@spinajs/testing';

import shipped from '../src/config/audit-scheduler.js';
import '../src/index.js';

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
