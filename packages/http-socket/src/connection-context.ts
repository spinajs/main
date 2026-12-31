import type { Socket } from 'socket.io';
import type { Principal } from '@spinajs/authz';
import { isObjectLike } from '@spinajs/util';
import type { SocketConnectionContext } from './interfaces.js';

const KEY = 'context';

export function storeConnectionContext(socket: Socket, context: Readonly<Record<string, unknown>>): void {
  const data: unknown = socket.data;
  if (isObjectLike(data)) Reflect.set(data, KEY, { ...context });
}

/** Empty for a socket whose stored state predates the key. */
export function connectionContextOf(socket: Socket): Readonly<Record<string, unknown>> {
  const data: unknown = socket.data;
  const context: unknown = isObjectLike(data) ? Reflect.get(data, KEY) : undefined;
  return isObjectLike(context) ? { ...context } : {};
}

const isPrincipal = (value: unknown): value is Principal =>
  isObjectLike(value) && typeof Reflect.get(value, 'type') === 'string' && typeof Reflect.get(value, 'id') === 'string' && typeof Reflect.get(value, 'authenticated') === 'boolean';

/** Whether every contributor that checks recoveries lets the recovered socket state `data` (a socket's `data`) come back. */
export async function contextsAllowRecovery(contributors: readonly SocketConnectionContext[], data: unknown): Promise<boolean> {
  const checks = contributors.filter((contributor) => typeof contributor.restorable === 'function');
  if (checks.length === 0) return true;
  const auth: unknown = isObjectLike(data) ? Reflect.get(data, 'auth') : undefined;
  const principal: unknown = isObjectLike(auth) ? Reflect.get(auth, 'principal') : undefined;
  if (!isPrincipal(principal)) return false;
  const stored: unknown = isObjectLike(data) ? Reflect.get(data, KEY) : undefined;
  const context = isObjectLike(stored) ? { ...stored } : {};
  for (const contributor of checks) {
    if ((await contributor.restorable?.(context, principal)) !== true) return false;
  }
  return true;
}
