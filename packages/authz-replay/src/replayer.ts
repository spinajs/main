import { AuthzConfigError, PolicyHashSource, ReplayInTransaction, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import { replayDecision } from '@spinajs/authz-ir';
import type { ReplayDeps } from '@spinajs/authz-ir';
import { PolicyVersionRecord, changeLogPrecisionMs } from '@spinajs/authz-orm/changelog';
import { Autoinject, Container, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Exception, NotSupported } from '@spinajs/exceptions';
import { modelDriver } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { ArtifactSource, Replayer, replayLimits } from '@spinajs/replay';
import type { Recording, ReplayBudget, ReplayOutcome, StateView } from '@spinajs/replay';

import { AUTHZ_POLICY_ARTIFACT, AUTHZ_REPLAY_DOMAIN } from './names.js';
import { outcomeOf } from './outcome.js';
import { nameUnserved } from './unserved.js';
import { rowParts } from './parts.js';
import { trailReplay } from './ports.js';
import { AuthzChangeReaders } from './readers.js';
import { DecisionRecording } from './recording.js';

// The stores, the policy versions and the trail table of their history are on this connection.
const authzDriver = (): OrmDriver => modelDriver(PolicyVersionRecord);

/** Under REPEATABLE READ the history would be read from the transaction's snapshot while the stores' current rows stay fresh. */
export function refuseInTransaction(): void {
  if (authzDriver().Transactions.Current !== undefined) throw new ReplayInTransaction();
}

/** Replays the recordings of the authz domain with the merged `replayDecision`, over the row history of the registered parts. */
@Injectable(Replayer)
export class AuthzReplayer extends Replayer {
  readonly domain = AUTHZ_REPLAY_DOMAIN;

  @Autoinject(Container)
  protected Container!: IContainer;

  // The history is read through this package's own scan, not through the view.
  async replay(recording: Recording, _view: StateView, signal: AbortSignal, budget: ReplayBudget): Promise<ReplayOutcome> {
    refuseInTransaction();
    const payload = recording.payload;
    if (!(payload instanceof DecisionRecording)) return { outcome: 'unknown', missing: [{ input: 'record', reason: 'the recording was not read from the decision log' }], divergences: [] };
    try {
      // The generic command has no principal and the route has the caller's: no guard may scope a replay read.
      const report = await runWithPrincipal(SYSTEM, async () => {
        const deps = await this.depsOf();
        return nameUnserved(await replayDecision(payload.record, deps, { signal, truncated: payload.truncated, maxChanges: budget.maxChanges }), (hash) => deps.loadPolicy(hash));
      });
      return outcomeOf(report);
    } catch (e) {
      // Rows of a tenant model cannot be read outside their tenant (tenancy-orm refuses the statement): the state at T
      // cannot be told, which is a gap of the replay and not a fault. TenantRequired by name: no dependency on tenancy.
      if (!(e instanceof NotSupported || (e instanceof Exception && e.name === 'TenantRequired'))) throw e;
      return { outcome: 'unknown', missing: [{ input: 'state', reason: `the current rows cannot be read: ${e.message}` }], divergences: [] };
    }
  }

  private async depsOf(): Promise<ReplayDeps> {
    const parts = await rowParts(this.Container);
    const hashes = await this.Container.resolveOptional(PolicyHashSource);
    return {
      ...trailReplay((await this.Container.resolve(AuthzChangeReaders)).reader(), parts.layouts),
      loadPolicy: await this.policyLoader(),
      contributors: parts.contributors,
      splicers: parts.splicers,
      ...(parts.attributes === undefined ? {} : { attributes: parts.attributes }),
      limits: { ...replayLimits(AUTHZ_REPLAY_DOMAIN, this.Container), precisionMs: changeLogPrecisionMs(authzDriver()) },
      ...(hashes === undefined ? {} : { currentPolicyHash: (domain: string) => hashes.policyHash(domain) }),
    };
  }

  private async policyLoader(): Promise<ReplayDeps['loadPolicy']> {
    // A promise at run time when a registered source has a dependency that resolves asynchronously.
    const sources = (await this.Container.resolve(Array.ofType(ArtifactSource))).filter((s) => s.kind === AUTHZ_POLICY_ARTIFACT);
    const source = sources.at(0);
    if (source === undefined || sources.length > 1) throw new AuthzConfigError(`authz-replay: ${sources.length} artifact sources are registered for ${AUTHZ_POLICY_ARTIFACT}; keep one`);
    return async (hash) => {
      const ir = await source.load(hash);
      return typeof ir === 'string' ? ir : undefined;
    };
  }
}
