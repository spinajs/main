import { DecisionReplay, PolicyHashSource, ReplayBusy, ReplayInTransaction, parseResourceKey } from '@spinajs/authz';
import type { ReplayOptions, ReplayReport, ResourceRef } from '@spinajs/authz';
import { decisionLogRow, readDecisionRecord } from '@spinajs/authz-orm/audit';
import { Autoinject, Container, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { REPLAY_MAX_CHANGES_LIMIT, ReplayBusy as DomainReplayBusy, ReplayService, replayLimits } from '@spinajs/replay';
import type { ReplayReport as DomainReport } from '@spinajs/replay';
import { ReplayReadInTransaction } from '@spinajs/replay-orm';

import { AUTHZ_REPLAY_DOMAIN } from './names.js';
import { AuthzReplayDetail, authzReportOf } from './outcome.js';
import { refuseInTransaction } from './replayer.js';

type Decision = ReplayReport['decision'];

const flag = (v: unknown): boolean => v === true || Number(v) === 1;

function resourceOf(key: string): ResourceRef {
  try {
    return parseResourceKey(key);
  } catch {
    return { type: key };
  }
}

/** What lane L reports of a row it cannot read back as a record: its plain columns. */
async function rowDecision(id: string): Promise<Decision | undefined> {
  const row = await decisionLogRow(id);
  if (row === undefined) return undefined;
  return { id: row.id, at: row.at.toJSDate().toISOString(), domain: row.domain, principal: row.principal, permission: row.permission, resource: resourceOf(row.resource), allowed: flag(row.allowed), cached: flag(row.cached), policyHash: row.policy_hash, modelVersions: {}, inputsHash: row.inputs_hash };
}

async function recordDecision(id: string): Promise<Decision | undefined> {
  const read = await readDecisionRecord(id);
  if (read === undefined) return undefined;
  const { inputs: _inputs, facts: _facts, ...decision } = read.record;
  return decision;
}

/** The authz `DecisionReplay` over `ReplayService`: the route and the command keep their port, their report and their errors. */
@Singleton()
@Injectable(DecisionReplay)
export class AuthzDecisionReplay extends DecisionReplay {
  @Autoinject(Container)
  protected Container!: IContainer;

  /**
   * @throws ReplayBusy of `@spinajs/authz` when `replay.domains.authz.concurrency` replays are running
   * @throws ReplayInTransaction inside a transaction open on the authz connection
   * @throws InvalidOperation for a `maxChanges` that is no positive integer, and for a `replay.*` setting out of bounds
   */
  async replay(decisionId: string, options: ReplayOptions = {}): Promise<ReplayReport | undefined> {
    refuseInTransaction();
    const started = Date.now();
    let report: DomainReport | undefined;
    try {
      report = await (await this.Container.resolve(ReplayService)).replay(AUTHZ_REPLAY_DOMAIN, decisionId, options);
    } catch (err) {
      if (err instanceof DomainReplayBusy) throw new ReplayBusy(err.concurrency);
      // The route and the command answer authz's refusal; R-02's reader refuses on a model's own connection.
      if (err instanceof ReplayReadInTransaction) throw new ReplayInTransaction();
      throw err;
    }
    if (report === undefined) return undefined;
    if (report.tree instanceof AuthzReplayDetail) return authzReportOf(report, report.tree.report);
    return this.bareReport(decisionId, report, options, started);
  }

  /**
   * The report of a replay the replayer handed no authz report for: rule 1 for a row that is not readable, or a limit
   * the service stopped it at (at its timeout it answers without waiting for the evaluator). Nothing was read for it.
   */
  private async bareReport(id: string, domain: DomainReport, options: ReplayOptions, started: number): Promise<ReplayReport | undefined> {
    const unreadable = domain.missing.some((m) => m.input === 'record');
    const decision = unreadable ? await rowDecision(id) : await recordDecision(id);
    if (decision === undefined) return undefined;
    const limits = replayLimits(AUTHZ_REPLAY_DOMAIN, this.Container);
    const maxChanges = unreadable || options.maxChanges === undefined ? limits.maxChanges : Math.min(options.maxChanges, REPLAY_MAX_CHANGES_LIMIT);
    const hashes = unreadable ? undefined : await this.Container.resolveOptional(PolicyHashSource);
    const bare: ReplayReport = {
      decision,
      currentPolicy: hashes?.policyHash(decision.domain) === decision.policyHash,
      replay: 'unreplayable',
      outcome: { recorded: decision.allowed ? 'allow' : 'deny', replayed: null },
      inputsHash: { recorded: decision.inputsHash, replayed: null },
      missing: [],
      divergence: [],
      tree: null,
      reads: [],
      limits: { changes: 0, maxChanges, keys: 0, durationMs: Date.now() - started },
    };
    return authzReportOf(domain, bare);
  }
}
