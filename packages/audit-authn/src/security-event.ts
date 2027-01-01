import { AUDIT_WIDTHS } from '@spinajs/audit';
import type { AuditInput, AuditOutcome, AuditSubject } from '@spinajs/audit';
import type { AuthnEvent } from '@spinajs/authn/contracts';

const OUTCOME: Record<AuthnEvent['outcome'], AuditOutcome> = { success: 'ok', failure: 'failed' };
const MAX_USER_AGENT = 255;
// What the authentication log never carried.
const LOG_OMIT: readonly string[] = ['data.userAgent', 'data.detail'];

// SR-19: a value holding `@` may be an email. Free text with one is never written, an id with one is hashed in a log.
const mayBeEmail = (value: unknown): boolean => String(value).includes('@');
const noEmail = (value: string): string => (mayBeEmail(value) ? '?' : value);

const refOf = (ref: { readonly type: unknown; readonly id: unknown } | undefined): AuditSubject | undefined => (ref ? { type: String(ref.type), id: String(ref.id) } : undefined);

// `record` refuses the whole event for a subject wider than its column: on a rejecting trail that would stop the login.
const fits = (ref: AuditSubject): boolean => ref.type !== '' && ref.id !== '' && ref.type.length <= AUDIT_WIDTHS.subject_type && ref.id.length <= AUDIT_WIDTHS.subject_id;

/** The paths to hash and to omit when the event goes to a log, whatever the trail's own lists say. */
export function logRedaction(e: AuthnEvent): { readonly hash: readonly string[]; readonly omit: readonly string[] } {
  const hash = (['identity', 'actor'] as const).filter((field) => mayBeEmail(e[field]?.id ?? '')).map((field) => `data.${field}`);
  return { hash, omit: LOG_OMIT };
}

/** `nameSubject` is false on a trail that hides `data.identity`: a subject cannot be hashed, so it must not repeat the identity in clear. */
export function securityInput(e: AuthnEvent, nameSubject: boolean): AuditInput {
  const identity = refOf(e.identity);
  const fields: [string, unknown][] = [
    ['strategy', e.strategy === undefined ? undefined : noEmail(e.strategy)],
    ['reason', e.reason === undefined ? undefined : noEmail(e.reason)],
    ['session', e.session],
    ['ip', e.ip],
    ['userAgent', e.userAgent?.slice(0, MAX_USER_AGENT)],
    ['identity', identity],
    ['actor', refOf(e.actor)],
    ['detail', e.data],
  ];
  const named = nameSubject && identity !== undefined && fits(identity);
  // Tells a reader of the trail why `of(identity)` does not find this event.
  if (identity !== undefined && !named) fields.push(['subjectOmitted', true]);
  const data = Object.fromEntries(fields.filter(([, value]) => value !== undefined));

  return { kind: 'security', action: noEmail(e.type), outcome: OUTCOME[e.outcome], at: e.at, ...(named ? { subject: identity } : {}), data };
}
