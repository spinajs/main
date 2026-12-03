import 'mocha';
import { expect } from 'chai';

import * as api from '../src/index.js';
import authzReplay from '../src/config/authz-replay.js';
import { TEST_CONFIG } from './support/db.js';

describe('the package index', () => {
  it('exports the public surface and nothing else', () => {
    expect(Object.keys(api).sort()).to.deep.equal(['AUTHZ_POLICY_ARTIFACT', 'AUTHZ_REPLAY_DOMAIN', 'AUTHZ_STATE_HISTORY', 'AUTHZ_STATE_TRAIL']);
  });

  it('names the domain, the artifact and the trail the store subpaths share', () => {
    expect(api.AUTHZ_REPLAY_DOMAIN).to.equal('authz');
    expect(api.AUTHZ_POLICY_ARTIFACT).to.equal('authz-policy');
    expect(api.AUTHZ_STATE_HISTORY).to.deep.equal({ trail: 'authz-state', hidden: 'record' });
  });

  it('configures the authz-state trail on the authz connection with lane L retention', () => {
    expect(authzReplay).to.deep.equal({ audit: { trails: { 'authz-state': { table: 'authz_state_history', connection: 'authz', retentionDays: 400 } } } });
    expect(TEST_CONFIG.audit).to.deep.equal(authzReplay.audit);
  });
});
