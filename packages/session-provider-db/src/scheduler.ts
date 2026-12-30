import { SessionProvider } from '@spinajs/authn-session';
import { AutoinjectService, InvalidConfiguration } from '@spinajs/configuration';
import { Schedule, ScheduledTask, SystemTask } from '@spinajs/scheduler';
import type { RunContext } from '@spinajs/scheduler';
import { DbSessionStore } from './index.js';

export const SESSION_SWEEP_SCHEDULE = 'authn.session.db.sweep';

/** Deletes expired sessions once per occurrence in the cluster; set `authn.session.db.cleanupInterval` to 0 to stop the timer of each instance. */
@Schedule(SESSION_SWEEP_SCHEDULE, { every: '10m', runOn: 'leader', overlap: 'skip', misfire: 'run-once' })
@SystemTask('deletes the expired sessions of all users')
export class SessionSweepTask extends ScheduledTask {
  // The configured store, which can be a subclass: injecting DbSessionStore by type would build a second store with its own timer.
  @AutoinjectService('authn.session', SessionProvider)
  protected Store: SessionProvider;

  public async execute(ctx: RunContext): Promise<{ removed: number }> {
    if (!(this.Store instanceof DbSessionStore)) {
      throw new InvalidConfiguration(`${SESSION_SWEEP_SCHEDULE} sweeps a DbSessionStore, but authn.session.service is ${this.Store.constructor.name}: do not import @spinajs/session-provider-db/scheduler`);
    }
    const out = { removed: await this.Store.cleanupExpired() };
    ctx.result(out);
    return out;
  }
}
