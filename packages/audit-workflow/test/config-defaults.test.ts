import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';

import { AUDIT_WORKFLOW_CONFIGURATION_SCHEMA, WORKFLOW_AUDIT_EVENTS, AuditWorkflowConfigBootstrapper } from '../src/index.js';

const expect = chai.expect;

async function auditWorkflowOf(config: Record<string, unknown>): Promise<unknown> {
  const app = await createTestApp({ bootstrap: false, config });
  try {
    return app.config.get(['audit', 'workflow']);
  } finally {
    await app.dispose();
  }
}

// No config file: a shipped audit.workflow without its required trail would fail every boot.
describe('audit-workflow schema defaults', function () {
  this.timeout(15000);

  it('fill a section that names its trail', async () => {
    expect(await auditWorkflowOf({ audit: { workflow: { trail: 'ops' } } })).to.deep.eq({ trail: 'ops', events: [...WORKFLOW_AUDIT_EVENTS], kinds: ['step', 'emit'], workflows: ['*'], exclude: [] });
  });

  it('leave an unset section unset, so nothing is recorded', async () => {
    expect(await auditWorkflowOf({})).to.eq(undefined);
  });
});

describe('AuditWorkflowConfigBootstrapper', () => {
  const SCHEMAS = '__configurationSchema__';
  const schemas = (): object[] => DI.get(Array.ofType<object>(SCHEMAS)) ?? [];

  it('registers the schema again after the import-time registration is gone', () => {
    const saved = [...schemas()];
    DI.uncache(SCHEMAS);
    try {
      expect(schemas()).to.not.include(AUDIT_WORKFLOW_CONFIGURATION_SCHEMA);
      new AuditWorkflowConfigBootstrapper().bootstrap();
      expect(schemas()).to.include(AUDIT_WORKFLOW_CONFIGURATION_SCHEMA);
    } finally {
      DI.uncache(SCHEMAS);
      for (const other of saved) DI.register(other).asValue(SCHEMAS);
    }
  });
});
