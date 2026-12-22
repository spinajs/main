import { createHash } from 'node:crypto';
import { AUDIT_WIDTHS, AuditConfigError, auditHash, hasHashSecret, trailConfig } from '@spinajs/audit';
import type { AuditInput, AuditKind, AuditOutcome, AuditSubject, TrailConfig } from '@spinajs/audit';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { normalizeFsPath, publishedFs } from '@spinajs/fs';
import type { FsAccess, FsActionContext, FsTarget } from '@spinajs/fs';

export interface FsAuditRule {
  readonly trail: string;
  readonly access: ReadonlySet<FsAccess>;
}

/** `audit.fs`, with the schema defaults filled in. */
export interface AuditFsConfig {
  readonly trail: string;
  readonly providers: Readonly<Record<string, { readonly trail?: string; readonly access: readonly FsAccess[] }>>;
}

/** `audit.fs.providers` by provider name, each with its trail (its own, else `audit.fs.trail`). */
export function fsAuditRules(section: AuditFsConfig): ReadonlyMap<string, FsAuditRule> {
  return new Map(Object.entries(section.providers).map(([name, own]) => [name, { trail: own.trail ?? section.trail, access: new Set(own.access) }]));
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
export function fsAuditSubject(provider: string, path: string): AuditSubject {
  const section = DI.get(Configuration)?.get<AuditFsConfig>(['audit', 'fs']);
  const rule = section === undefined ? undefined : fsAuditRules(section).get(provider);
  if (rule === undefined) throw new AuditConfigError(`audit-fs: provider ${JSON.stringify(provider)} is not listed in audit.fs.providers`);
  const trail = trailConfig(rule.trail);
  const form = fsPathForm(trail);
  if (form === 'hidden') throw new AuditConfigError(`audit-fs: trail ${JSON.stringify(trail.name)} masks or omits data.path; its file events have no subject`);
  if (form === 'hashed' && !hasHashSecret()) {
    throw new AuditConfigError(`audit-fs: trail ${JSON.stringify(trail.name)} hashes data.path without audit.hashKey.secret; a key that is random per process cannot find the events`);
  }
  return subjectOf(provider, normalizeFsPath(path, publishedFs(provider)?.BasePath), form === 'hashed');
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
