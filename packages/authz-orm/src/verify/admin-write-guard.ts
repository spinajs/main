import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AuthzConfigError, PolicyWriteGuard, PolicyWriteRefused } from '@spinajs/authz';
import type { AdminContext, AuthorizationModel, AuthzCommand, AuthzService, IRCompileContext, PendingCommands, PolicyWriteNote, PolicyWriteVerdict } from '@spinajs/authz';
import type { CompiledPolicy, PolicyService } from '@spinajs/authz-ir';
import { Config } from '@spinajs/configuration';
import { Injectable, Singleton } from '@spinajs/di';

import { compileDomainPolicy } from '../policy/compile.js';
import { VERIFY_DEFAULTS } from './schema.js';

interface AssertionSet {
  readonly assertions: readonly unknown[];
}

/** The part of `@spinajs/authz-verify` the guard calls. Typed here: the package is an optional peer, loaded only when the guard judges a batch. */
export interface GuardVerifier {
  judgePolicyChange(
    before: unknown,
    after: unknown,
    set: AssertionSet,
    options: { k: number; onUndecided: 'reject' | 'allow'; timeoutMs: number },
  ): Promise<{
    refusal?: { code: string; assertion: string; message: string; counterexample?: unknown };
    preexisting: readonly string[];
    undecided: readonly { assertion: string; was: string }[];
  }>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isAssertionSet = (v: unknown): v is AssertionSet => isObject(v) && Array.isArray(v.assertions);
const isVerifier = (v: unknown): v is GuardVerifier => isObject(v) && typeof v.judgePolicyChange === 'function';

function contextOf(service: AuthzService, model: AuthorizationModel): IRCompileContext {
  const context = service.irContext?.(model);
  if (context === undefined) throw new AuthzConfigError('authz.verify.guardAdminWrites is on, but this AuthzService has no irContext(): the guard cannot compile the policy');
  return context;
}

/** A pending batch that keeps what the models said about its commands while compiling it. */
interface Pending extends PendingCommands {
  readonly appliedAt: number[];
  readonly notes: PolicyWriteNote[];
}

function pendingOf(commands: readonly AuthzCommand[]): Pending {
  const appliedAt: number[] = [];
  const notes: PolicyWriteNote[] = [];
  return {
    commands,
    appliedAt,
    notes,
    applied: (c) => void appliedAt.push(commands.indexOf(c)),
    unchecked: (c, what) => void notes.push({ index: commands.indexOf(c), text: `not checked: ${what}` }),
  };
}

const undecidedNote = (u: { assertion: string; was: string }): PolicyWriteNote => ({ text: u.was === 'unknown' ? `not decided before or after this write: ${u.assertion}` : `not decided after this write (authz.verify.onUndecided is 'allow'): ${u.assertion}` });

/** The admin-write guard: refuses a batch whose policy change breaks one of the app's assertions. */
@Singleton()
@Injectable(PolicyWriteGuard)
export class AssertionWriteGuard extends PolicyWriteGuard {
  // A variable specifier: tsc must not resolve a package no project reference names.
  protected readonly verifyModule: string = '@spinajs/authz-verify';

  @Config('authz.verify.guardAdminWrites', { defaultValue: VERIFY_DEFAULTS.guardAdminWrites })
  protected Enabled: boolean;

  @Config('authz.verify.assertions', { defaultValue: VERIFY_DEFAULTS.assertions })
  protected Assertions: string;

  @Config('authz.verify.onUndecided', { defaultValue: VERIFY_DEFAULTS.onUndecided })
  protected OnUndecided: 'reject' | 'allow';

  @Config('authz.verify.bound', { defaultValue: VERIFY_DEFAULTS.bound })
  protected Bound: number;

  @Config('authz.verify.timeoutMs', { defaultValue: VERIFY_DEFAULTS.timeoutMs })
  protected TimeoutMs: number;

  async checkBatch(commands: readonly AuthzCommand[], ctx: AdminContext, pin: () => Promise<void>): Promise<PolicyWriteVerdict> {
    if (this.Enabled !== true) return { judged: false, notes: [] };
    // One compile in memory tells whether any model has a say about the batch; a data write ends here.
    const probe = pendingOf(commands);
    await this.compile(ctx, probe);
    if (probe.appliedAt.length === 0) return { judged: false, notes: probe.notes };

    await pin();
    const before = await this.compile(ctx);
    const pending = pendingOf(commands);
    const after = await this.compile(ctx, pending);
    // "Changes nothing" is true of the pinned version only, so the batch must still commit on it.
    if (before.canonical === after.canonical) return { judged: true, notes: pending.notes };

    const [verify, set] = await Promise.all([this.verifier(), this.assertionSet()]);
    const outcome = await verify.judgePolicyChange(before.ir, after.ir, set, { k: this.Bound, onUndecided: this.OnUndecided, timeoutMs: this.TimeoutMs });
    const { refusal } = outcome;
    if (refusal !== undefined) {
      const detail = { assertion: refusal.assertion, ...(refusal.counterexample === undefined ? {} : { counterexample: refusal.counterexample }) };
      // A model that applies a command only on the probe's compile still names the command the refusal stands at.
      const appliedAt = pending.appliedAt.length > 0 ? pending.appliedAt : probe.appliedAt;
      throw new PolicyWriteRefused(Math.min(...appliedAt), refusal.code, refusal.message, undefined, detail);
    }
    const violated = outcome.preexisting.map((assertion): PolicyWriteNote => ({ text: `already violated before this write: ${assertion}` }));
    return { judged: true, notes: [...pending.notes, ...violated, ...outcome.undecided.map(undecidedNote)] };
  }

  /** `@spinajs/authz-verify`, loaded on the first batch the guard judges. */
  protected async verifier(): Promise<GuardVerifier> {
    const loaded: unknown = await import(this.verifyModule).catch((e: unknown) => {
      // The ts-node/esm loader rethrows a failed resolution without its code, so the message is matched too.
      if (isObject(e) && (e.code === 'ERR_MODULE_NOT_FOUND' || String(e.message).startsWith(`Cannot find package '${this.verifyModule}'`))) throw new AuthzConfigError('authz.verify.guardAdminWrites is on: install @spinajs/authz-verify', { cause: e });
      throw e;
    });
    if (!isVerifier(loaded)) throw new AuthzConfigError(`${this.verifyModule} has no judgePolicyChange(): install a version that has the admin-write guard`);
    return loaded;
  }

  protected async assertionSet(): Promise<AssertionSet> {
    const file = resolve(process.cwd(), this.Assertions);
    const loaded: unknown = await import(pathToFileURL(file).href).catch((e: unknown) => {
      throw new AuthzConfigError(`authz.verify.assertions: cannot load ${file}`, { cause: e });
    });
    const set = isObject(loaded) ? loaded.default : undefined;
    if (!isAssertionSet(set)) throw new AuthzConfigError(`authz.verify.assertions: ${file} must export defineAssertions(...) as its default export`);
    return set;
  }

  /** The domain's policy as its models compile it now, or as if `pending` had committed. */
  private compile(ctx: AdminContext, pending?: PendingCommands): Promise<CompiledPolicy> {
    const service: PolicyService = {
      models: () => ctx.authz.models(),
      irContext: (model) => ({ ...contextOf(ctx.authz, model), ...(pending === undefined ? {} : { pending }) }),
    };
    return compileDomainPolicy(ctx.domain, service, { stored: 'include' });
  }
}
