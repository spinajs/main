import { audit, trailConfig } from '@spinajs/audit';
import type { AuditOutcome } from '@spinajs/audit';
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { FsMiddleware } from '@spinajs/fs';
import type { FsAccess, FsActionContext, FsFailurePhase, FsTarget, fs } from '@spinajs/fs';

import { fsAuditEvent, fsAuditRules, fsPathForm, outcomeOf } from './rules.js';
import type { AuditFsConfig } from './rules.js';

const STARTED = Symbol('audit.fs.started');
const RECORDING = Symbol('audit.fs.recording');

/** Writes an audit event for every target of a file action whose provider `audit.fs.providers` lists. */
@Injectable(FsMiddleware)
export class FsAuditMiddleware extends FsMiddleware {
  public override order = 900;

  @Config('audit.fs')
  protected Section!: AuditFsConfig;

  public override isEnabled(provider: fs): boolean {
    return fsAuditRules(this.Section).has(provider.Name);
  }

  public before(ctx: FsActionContext): Promise<void> {
    ctx.state.set(STARTED, performance.now());
    return Promise.resolve();
  }

  public override async after(ctx: FsActionContext, result: unknown): Promise<unknown> {
    ctx.state.set(RECORDING, true);
    await this.record(ctx, 'ok');
    return result;
  }

  public override async failed(ctx: FsActionContext, error: unknown, phase: FsFailurePhase): Promise<void> {
    // An `ok` event that could not be written fails the action on a reject trail: the IO did not fail.
    if (ctx.state.get(RECORDING) === true) return;
    // 'after': the file action was done and an earlier middleware's after hook threw; the event keeps that error.
    await this.record(ctx, phase === 'after' ? 'ok' : outcomeOf(error), error);
  }

  private async record(ctx: FsActionContext, outcome: AuditOutcome, error?: unknown): Promise<void> {
    const rules = fsAuditRules(this.Section);
    const started = ctx.state.get(STARTED);
    const ms = typeof started === 'number' ? Math.round(performance.now() - started) : undefined;
    const byTrail = new Map<string, { target: FsTarget; access: readonly FsAccess[] }[]>();
    for (const target of ctx.targets) {
      const rule = rules.get(target.fs.Name);
      const access = rule === undefined ? [] : target.access.filter((kind) => rule.access.has(kind));
      if (rule === undefined || access.length === 0) continue;
      byTrail.set(rule.trail, [...(byTrail.get(rule.trail) ?? []), { target, access }]);
    }
    // Every trail gets its events before a rejecting one fails the action.
    const results = await Promise.allSettled(
      [...byTrail].map(async ([trail, targets]) => {
        const form = fsPathForm(trailConfig(trail));
        await audit().record(
          targets.map(({ target, access }) => fsAuditEvent(ctx, target, access, outcome, form, error, ms)),
          { trail },
        );
      }),
    );
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (rejected !== undefined) throw rejected.reason;
  }
}
