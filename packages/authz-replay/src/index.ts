// `@spinajs/authz-replay`: importing it registers the decision recordings and the policy artifacts with
// @spinajs/replay, and the migrations of the authz-state trail on the authz connection.
export * from './names.js';
export { AuthzStateCoverage_2026_11_25_01_00_01, AuthzStateTrail_2026_11_25_01_00_00 } from './migrations.js';
export { DecisionRecording, DecisionRecordingSource } from './recording.js';
export { PolicyArtifactSource } from './artifact.js';
export { oneEntity } from './layout.js';
export type { KindLayout, StreamRow } from './layout.js';
export { RowAttributeContributors, RowContributors, RowSplicers } from './tokens.js';
export { AuthzChangeReaders, TrailChangeReaders } from './readers.js';
export { rowKeyState, trailReplay } from './ports.js';
export { AuthzReplayDetail } from './outcome.js';
export { AuthzReplayer } from './replayer.js';
export { AuthzDecisionReplay } from './decision-replay.js';
// Importing streams.js registers ResourceHistoryContributor (AuthzContributor), LateResourceRegistration (QueryMiddleware)
// and the di.resolved.Orm listener that register the relation columns of @AccessResource models for row history.
export { ResourceHistoryContributor } from './resources/streams.js';
// Registers ResourceColumnContributor as the row part of the column kind.
export { ResourceColumnContributor } from './resources/contributor.js';
export * from './attributes/index.js';
