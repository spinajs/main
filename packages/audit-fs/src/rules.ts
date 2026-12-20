import { createHash } from 'node:crypto';
import { AUDIT_WIDTHS, AuditConfigError, DEFAULT_TRAIL, auditHash, hasHashSecret, trailConfig } from '@spinajs/audit';
import type { AuditInput, AuditKind, AuditOutcome, AuditSubject, TrailConfig } from '@spinajs/audit';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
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

/** How a trail writes `data.path`: the subject id shows no more of the path than that. */
export type FsPathForm = 'clear' | 'hashed' | 'hidden';

// As the audit core matches paths: `*` is any one segment, and a longer path never reaches the path string.
const reachesPath = (path: string): boolean => {
  const segments = path.split('.');
  return segments.length === 2 && segments[0] === 'data' && (segments[1] === 'path' || segments[1] === '*');
};

export function fsPathForm(trail: Pick<TrailConfig, 'omit' | 'mask' | 'hash'>): FsPathForm {
  if ([...trail.omit, ...trail.mask].some(reachesPath)) return 'hidden';
  return trail.hash.some(reachesPath) ? 'hashed' : 'clear';
}

const errorName = (error: unknown): string => (error instanceof Error ? error.constructor.name : typeof error);

function subjectOf(provider: string, path: string, hashed: boolean): AuditSubject {
  const key = `${provider}:${hashed ? auditHash(path) : path}`;
  return { type: 'fs', id: key.length > AUDIT_WIDTHS.subject_id ? createHash('sha256').update(key).digest('hex') : key };
}

/** The subject the file events of `path` on `provider` are stored under, for `audit().trail(name).of()` and `forget()`. */
export function fsAuditSubject(provider: string, path: string, container: IContainer = DI.RootContainer): AuditSubject {
  const rule = fsAuditRules(container.get(Configuration)?.get<unknown>(['audit', 'fs'])).get(provider);
  if (rule === undefined) throw new AuditConfigError(`audit-fs: provider ${JSON.stringify(provider)} is not listed in audit.fs.providers`);
  const trail = trailConfig(rule.trail, container);
  const form = fsPathForm(trail);
  if (form === 'hidden') throw new AuditConfigError(`audit-fs: trail ${JSON.stringify(trail.name)} masks or omits data.path; its file events have no subject`);
  if (form === 'hashed' && !hasHashSecret(container)) {
    throw new AuditConfigError(`audit-fs: trail ${JSON.stringify(trail.name)} hashes data.path without audit.hashKey.secret; a key that is random per process cannot find the events`);
  }
  return subjectOf(provider, path, form === 'hashed');
}

export function fsAuditEvent(ctx: FsActionContext, target: FsTarget, access: readonly FsAccess[], outcome: AuditOutcome, form: FsPathForm, error?: unknown, ms?: number): AuditInput {
  const subject = form === 'hidden' ? undefined : subjectOf(target.fs.Name, target.path, form === 'hashed');
  return {
    kind: kindOf(access),
    action: `fs.${ctx.action}`,
    ...(subject === undefined ? {} : { subject }),
    outcome,
    data: {
      fs: target.fs.Name,
      path: target.path,
      role: target.role,
      access,
      // Tells a reader of the trail why `of()` does not find this event.
      ...(subject === undefined ? { subjectOmitted: true } : {}),
      ...(ms === undefined ? {} : { ms }),
      ...(error === undefined ? {} : { error: errorName(error) }),
    },
  };
}
