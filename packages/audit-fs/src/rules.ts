import { createHash } from 'node:crypto';
import { AUDIT_WIDTHS, DEFAULT_TRAIL } from '@spinajs/audit';
import type { AuditInput, AuditKind, AuditOutcome } from '@spinajs/audit';
import { Forbidden } from '@spinajs/exceptions';
import type { FsAccess, FsActionContext, FsTarget } from '@spinajs/fs';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

export interface FsAuditRule {
  readonly trail: string;
  readonly access: ReadonlySet<FsAccess>;
}

const KINDS: readonly FsAccess[] = ['read', 'stat', 'list', 'write', 'delete', 'share'];
const DEFAULT_ACCESS: readonly FsAccess[] = ['read', 'share'];

const accessOf = (value: unknown): ReadonlySet<FsAccess> => new Set(Array.isArray(value) ? KINDS.filter((kind) => value.includes(kind)) : DEFAULT_ACCESS);

/** `audit.fs.providers` by provider name, each with its trail (its own, else `audit.fs.trail`, else 'default'). */
export function fsAuditRules(section: unknown): ReadonlyMap<string, FsAuditRule> {
  const rules = new Map<string, FsAuditRule>();
  if (!isRecord(section) || !isRecord(section.providers)) return rules;
  const shared = typeof section.trail === 'string' ? section.trail : DEFAULT_TRAIL;
  for (const [name, entry] of Object.entries(section.providers)) {
    const own = isRecord(entry) ? entry : {};
    rules.set(name, { trail: typeof own.trail === 'string' ? own.trail : shared, access: accessOf(own.access) });
  }
  return rules;
}

function kindOf(access: readonly FsAccess[]): AuditKind {
  if (access.some((a) => a === 'write' || a === 'delete')) return 'data';
  return access.includes('share') ? 'action' : 'read';
}

export const outcomeOf = (error: unknown): AuditOutcome => (error instanceof Forbidden ? 'denied' : 'failed');

const errorName = (error: unknown): string => (error instanceof Error ? error.constructor.name : typeof error);

export function fsAuditEvent(ctx: FsActionContext, target: FsTarget, access: readonly FsAccess[], outcome: AuditOutcome, error?: unknown, ms?: number): AuditInput {
  const key = `${target.fs.Name}:${target.path}`;
  return {
    kind: kindOf(access),
    action: `fs.${ctx.action}`,
    subject: { type: 'fs', id: key.length > AUDIT_WIDTHS.subject_id ? createHash('sha256').update(key).digest('hex') : key },
    outcome,
    data: {
      fs: target.fs.Name,
      path: target.path,
      role: target.role,
      access,
      ...(ms === undefined ? {} : { ms }),
      ...(error === undefined ? {} : { error: errorName(error) }),
    },
  };
}
