import { AuthzAdminFailure } from '@spinajs/authz';
import type { AuthzCommand, AuthzService, Principal } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

/** `authz.admin.maxBatch`; 100 is AuthzAdmin's own default. */
export function maxBatch(): number {
  const value = DI.get(Configuration)?.get<unknown>(['authz', 'admin', 'maxBatch']);
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 100;
}

/** Runs `commands` in batches of `maxBatch()`; the first refused command throws, the batches before it stay done. */
export async function executeAll(authz: AuthzService, actor: Principal, commands: readonly AuthzCommand[], reason: string): Promise<void> {
  const size = maxBatch();
  for (let at = 0; at < commands.length; at += size) {
    for (const r of await authz.admin().execute(actor, commands.slice(at, at + size), { reason })) {
      if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
    }
  }
}
