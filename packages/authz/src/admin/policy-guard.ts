import { AuthzAdminFailure } from '../contracts/admin.js';
import type { AdminContext, AuthzCommand } from '../contracts/admin.js';
import { AuthzConfigError } from '../contracts/errors.js';
import { isObject } from '../engine/internal/util.js';
import { adminContainer } from './context.js';

/** What a guard tells the caller of a batch it let through. `index` names the command it is about; without one it is about the batch. */
export interface PolicyWriteNote {
  readonly index?: number;
  readonly text: string;
}

export interface PolicyWriteVerdict {
  /** The guard's answer rests on the policy it read after `pin()`, a "this batch changes nothing" included: the batch then commits only on the version pinned. */
  readonly judged: boolean;
  readonly notes: readonly PolicyWriteNote[];
}

/**
 * The admin-write guard: judges the policy a batch would leave before anything is applied, and refuses by throwing
 * PolicyWriteRefused. Runs after validation and the permission checks, outside the transaction.
 */
export abstract class PolicyWriteGuard {
  /**
   * `pin()` reads the domain's version and makes every model re-read its stores. A guard calls it before it reads
   * the policy it judges; one that judges nothing does not call it, and the batch then costs no read.
   */
  abstract checkBatch(commands: readonly AuthzCommand[], ctx: AdminContext, pin: () => Promise<void>): Promise<PolicyWriteVerdict>;
}

/** A guard's refusal of the command at `index`; `detail` carries structured facts such as a counterexample. */
export class PolicyWriteRefused extends AuthzAdminFailure {
  constructor(
    readonly index: number,
    code: string,
    message: string,
    field?: string,
    readonly detail?: Readonly<Record<string, unknown>>,
  ) {
    super(code, message, field);
  }
}

/** Every PolicyWriteGuard along the domain's container lineage, in order. @throws PolicyWriteRefused, AuthzConfigError */
export async function checkPolicyWrites(commands: readonly AuthzCommand[], ctx: AdminContext, pin: () => Promise<void>): Promise<PolicyWriteVerdict> {
  const container = adminContainer(ctx);
  const notes: PolicyWriteNote[] = [];
  let judged = false;
  if (!container.hasRegistered(PolicyWriteGuard)) return { judged, notes };
  for (const guard of [...(await container.resolve(Array.chainOf(PolicyWriteGuard)))]) {
    if (!isObject(guard) || typeof guard.checkBatch !== 'function') throw new AuthzConfigError(`Authz domain ${JSON.stringify(ctx.domain)}: a registered PolicyWriteGuard has no checkBatch()`);
    const verdict = await guard.checkBatch(commands, ctx, pin);
    judged ||= verdict.judged;
    notes.push(...verdict.notes);
  }
  return { judged, notes };
}
