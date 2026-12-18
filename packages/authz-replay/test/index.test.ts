import 'mocha';
import { expect } from 'chai';
import { DecisionReplay } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { ArtifactSource, RecordingSource, Replayer } from '@spinajs/replay';
import { HistoryChangeReader } from '@spinajs/replay-orm';

import * as api from '../src/index.js';
// Imported after the package: lane L's replay must still be registered before AuthzDecisionReplay.
import { DbDecisionReplay } from '@spinajs/authz-orm/replay';
import authzReplay from '../src/config/authz-replay.js';
import { TEST_CONFIG } from './support/db.js';

describe('the package index', () => {
  it('exports the public surface and nothing else', () => {
    expect(Object.keys(api).sort()).to.deep.equal([
      'AUTHZ_POLICY_ARTIFACT',
      'AUTHZ_REPLAY_DOMAIN',
      'AUTHZ_STATE_HISTORY',
      'AUTHZ_STATE_TRAIL',
      'AuthzChangeReaders',
      'AuthzDecisionReplay',
      'AuthzReplayDetail',
      'AuthzReplayer',
      'AuthzStateCoverage_2026_11_25_01_00_01',
      'AuthzStateTrail_2026_11_25_01_00_00',
      'DecisionRecording',
      'DecisionRecordingSource',
      'PolicyArtifactSource',
      'ResourceColumnContributor',
      'ResourceHistoryContributor',
      'RowAttributeContributors',
      'RowContributors',
      'RowSplicers',
      'ScopeAttributeRowContributor',
      'TrailChangeReaders',
      'oneEntity',
      'rowKeyState',
      'trailReplay',
    ]);
  });

  it('registers the decision recordings and the policy artifacts with @spinajs/replay', () => {
    // getRegisteredTypes answers null for a token nothing is registered under, and chai's include passes on null.
    expect(DI.getRegisteredTypes(RecordingSource) ?? []).to.include(api.DecisionRecordingSource);
    expect(DI.getRegisteredTypes(ArtifactSource) ?? []).to.include(api.PolicyArtifactSource);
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

  it('reads row history through the trails unless another change reader is registered', () => {
    expect(DI.resolve(api.AuthzChangeReaders)).to.be.instanceOf(api.TrailChangeReaders);
    expect(DI.resolve(api.AuthzChangeReaders).reader()).to.be.instanceOf(HistoryChangeReader);
    const layout = api.oneEntity('tuple', 'authz_rebac_tuple');
    expect([layout.entities(), layout.keyOf('authz_rebac_tuple', 'k1'), layout.rowOf('k1'), layout.coverageOf(undefined)]).to.deep.equal([['authz_rebac_tuple'], 'k1', { entity: 'authz_rebac_tuple', id: 'k1' }, ['authz_rebac_tuple']]);
  });

  it("registers the authz replayer, and its DecisionReplay after lane L's", () => {
    expect(DI.getRegisteredTypes(Replayer) ?? []).to.include(api.AuthzReplayer);
    expect(DI.getRegisteredTypes(DecisionReplay) ?? []).to.include(DbDecisionReplay);
    expect((DI.getRegisteredTypes(DecisionReplay) ?? []).at(-1)).to.equal(api.AuthzDecisionReplay);
    expect(DI.resolve(DecisionReplay)).to.be.instanceOf(api.AuthzDecisionReplay);
  });
});
