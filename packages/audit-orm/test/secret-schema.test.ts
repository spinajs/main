import 'mocha';
import { expect } from 'chai';
import { configurationViolations } from '@spinajs/testing';

import { AUDIT_SEAL_CONFIGURATION_SCHEMA } from '../src/seal/schema.js';
import { AUDIT_QUEUE_CONFIGURATION_SCHEMA } from '../src/queue/schema.js';

const violations = (audit: object) => configurationViolations({ schemas: [AUDIT_SEAL_CONFIGURATION_SCHEMA, AUDIT_QUEUE_CONFIGURATION_SCHEMA], config: { audit } });

const UNLOADED = 'aws-secrets://prod/audit/key-of-the-year-2026';
const LOADED = '0123456789+abcdef/0123456789=://abcdef';

const sections = (secret: string) => ({
  seal: { keys: [{ id: '2027', secret: LOADED }, { id: '2026', secret }] },
  queue: { signing: { keyId: '2026', secret }, verify: { keys: { app: [{ id: '2026', secret }] } } },
});

describe('audit-orm secrets', () => {
  it('refuses every key whose protocol is not registered, in a list of keys too', async () => {
    expect(await violations(sections(UNLOADED))).to.have.members(['audit.seal.keys.1.secret', 'audit.queue.signing.secret', 'audit.queue.verify.keys.app.0.secret']);
  });

  it('accepts a secret that holds :// further on', async () => {
    expect(await violations(sections(LOADED))).to.deep.eq([]);
  });
});
