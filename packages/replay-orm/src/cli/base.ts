import { setTimeout as sleep } from 'node:timers/promises';

import { CliCommand } from '@spinajs/cli';
import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { OrmMigrationGuard, resolveMigrationTool } from '@spinajs/orm';
import { ReplayBusy, ReplayService, replayLimits } from '@spinajs/replay';
import type { ReplayReport, ReplayRunOptions, ReplayVerdict } from '@spinajs/replay';

export interface ReplayCliOptions {
  readonly format?: string;
  readonly maxChanges?: string;
  readonly failOn?: string;
}

export const REPLAY_FORMATS = ['text', 'json'] as const;
export const REPLAY_FAIL_ON = ['divergent', 'unreplayable', 'never'] as const;

// --fail-on fails at its verdict and every one after it.
const SEVERITY: Record<ReplayVerdict | 'never', number> = { faithful: 0, divergent: 1, unreplayable: 2, never: 3 };

function choice<T extends string>(value: string | undefined, fallback: T, allowed: readonly T[], flag: string): T {
  const v = value === undefined ? fallback : allowed.find((a) => a === value);
  if (v === undefined) throw new Error(`replay: ${flag} must be one of ${allowed.join(', ')}`);
  return v;
}

function maxChangesOf(raw: string | undefined): ReplayRunOptions {
  if (raw === undefined) return {};
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`replay: --max-changes must be a positive integer, not ${raw}`);
  return { maxChanges: n };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const named = (name: string, key: string | undefined): string => (key === undefined ? name : `${name} ${key}`);

/**
 * What `spinajs replay <domain> <id>` and a domain's own alias of it share: the flags, the wait while the domain's
 * replays are busy, the report and the exit code. The Cli boots only the command, so the ORM and the replay service are
 * resolved when it runs. No principal is set: a domain whose reads need one sets it in its own parts.
 */
export abstract class ReplayCliCommand extends CliCommand {
  @Autoinject(Container)
  public Container: IContainer;

  /** Set by tests; else the registered `ReplayService`. */
  public Replay?: ReplayService;

  /** How long to wait before asking again while the domain's `concurrency` replays run in this process. */
  public RetryMs = 1000;

  /** How long to keep asking; else twice the domain's `timeoutMs`. Set by tests. */
  public BusyWaitMs?: number;

  protected out(line: string): void {
    process.stdout.write(`${line}\n`);
  }

  protected warn(line: string): void {
    process.stderr.write(`${line}\n`);
  }

  protected fail(message: string): void {
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }

  /**
   * A replay reads history and must not vouch for it: booted as a migration tool's, the Orm gets no coverage recorded by
   * any package, and the two checks of an application's boot run here.
   */
  protected async boot(): Promise<void> {
    const { Orm: orm } = await resolveMigrationTool(this.Container);
    await (await this.Container.child().resolve(OrmMigrationGuard, [{ Enabled: true }])).check(orm);
    if (orm.StrictTableCheck) await orm.reloadTableInfo({ strict: true });
  }

  /** Replays one recording and prints its report; any error is one line on stderr and exit code 1. */
  protected async replayAndReport(domain: string, id: string, options: ReplayCliOptions): Promise<void> {
    try {
      const format = choice(options.format, 'text', REPLAY_FORMATS, '--format');
      const failOn = choice(options.failOn, 'divergent', REPLAY_FAIL_ON, '--fail-on');
      const run = maxChangesOf(options.maxChanges);
      await this.boot();
      const report = await this.replayOnce(domain, id, run);
      if (report === undefined) {
        this.fail(`replay: no recording ${id} in the domain ${domain}`);
        return;
      }
      if (format === 'json') this.out(JSON.stringify(report, null, 2));
      else this.print(report);
      if (SEVERITY[report.replay] >= SEVERITY[failOn]) this.fail(`replay: the recording is ${report.replay} (--fail-on ${failOn})`);
    } catch (e) {
      this.fail(messageOf(e));
    }
  }

  protected print(r: ReplayReport): void {
    this.out(r.evidence === undefined ? r.replay : `${r.replay} (evidence: ${r.evidence})`);
    this.out(`recording ${r.id} of the domain ${r.domain}`);
    if (r.missing.length > 0) this.out('missing:');
    for (const m of r.missing) this.out(`  ${named(m.input, m.key)}: ${m.reason}`);
    if (r.missing.some((m) => m.input === 'timeout')) this.out(`the replay stopped at its wall clock, which says nothing of the recording: raise replay.domains.${r.domain}.timeoutMs (else replay.timeoutMs) and run it again`);
    if (r.divergences.length > 0) this.out('divergence:');
    for (const v of r.divergences) this.out(`  ${named(v.part, v.key)}: recorded ${v.recorded}, replayed ${v.replayed}`);
    if (r.tree !== undefined) this.out(`tree: ${JSON.stringify(r.tree)}`);
  }

  /**
   * A replay of the domain still holds its slot: one that runs, or one abandoned at its timeout whose replayer has not
   * settled. One that ignores its signal never settles, so the wait is bounded and said on stderr.
   */
  private async replayOnce(domain: string, id: string, options: ReplayRunOptions): Promise<ReplayReport | undefined> {
    const replay = (this.Replay ??= await this.Container.resolve(ReplayService));
    let wait: { readonly until: number; readonly ms: number } | undefined;
    for (;;) {
      try {
        return await replay.replay(domain, id, options);
      } catch (e) {
        if (!(e instanceof ReplayBusy)) throw e;
        if (wait === undefined) {
          const ms = this.BusyWaitMs ?? 2 * replayLimits(domain).timeoutMs;
          wait = { until: Date.now() + ms, ms };
          this.warn(`${e.message}; asking again every ${this.RetryMs} ms`);
        } else if (Date.now() >= wait.until) {
          throw new Error(`${e.message}; still busy after ${wait.ms} ms: a replayer of the domain that ignores its signal keeps its slot`, { cause: e });
        }
        await sleep(this.RetryMs);
      }
    }
  }
}
