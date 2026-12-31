import type { IEmail } from './interfaces.js';

export const REDACTED = '[redacted]';

export function hasSecrets(email: Pick<IEmail, 'redact'>): boolean {
  return email.redact?.some((s) => s.length > 0) ?? false;
}
