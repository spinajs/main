import type { Socket } from 'socket.io';
import type { Principal } from '@spinajs/authz';
import type { SocketConnectionContext } from './interfaces.js';

const KEY = 'context';

const isObject = (value: unknown): value is object => value !== null && typeof value === 'object';

export function storeConnectionContext(socket: Socket, context: Readonly<Record<string, unknown>>): void {
  const data: unknown = socket.data;
  if (isObject(data)) Reflect.set(data, KEY, { ...context });
}

/** Empty for a socket whose stored state predates the key. */
export function connectionContextOf(socket: Socket): Readonly<Record<string, unknown>> {
  const data: unknown = socket.data;
  const context: unknown = isObject(data) ? Reflect.get(data, KEY) : undefined;
  return isObject(context) ? { ...context } : {};
}

const isPrincipal = (value: unknown): value is Principal =>
  isObject(value) && typeof Reflect.get(value, 'type') === 'string' && typeof Reflect.get(value, 'id') === 'string' && typeof Reflect.get(value, 'authenticated') === 'boolean';

/** Whether every contributor that checks recoveries lets the recovered socket state `data` (a socket's `data`) come back. */
export async function contextsAllowRecovery(contributors: readonly SocketConnectionContext[], data: unknown): Promise<boolean> {
  const checks = contributors.filter((contributor) => typeof contributor.restorable === 'function');
  if (checks.length === 0) return true;
  const auth: unknown = isObject(data) ? Reflect.get(data, 'auth') : undefined;
  const principal: unknown = isObject(auth) ? Reflect.get(auth, 'principal') : undefined;
  if (!isPrincipal(principal)) return false;
  const stored: unknown = isObject(data) ? Reflect.get(data, KEY) : undefined;
  const context = isObject(stored) ? { ...stored } : {};
  for (const contributor of checks) {
    if ((await contributor.restorable?.(context, principal)) !== true) return false;
  }
  return true;
}
