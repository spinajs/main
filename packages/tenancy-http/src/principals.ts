import type { Principal } from '@spinajs/principal';
import { isObjectLike } from '@spinajs/util';

// The store's keys of other packages (authz, authn) are not in this package's types: they are read by name and checked.
export const readStore = (store: object, key: string): unknown => Reflect.get(store, key) as unknown;

function isPrincipal(value: unknown): value is Principal {
  return isObjectLike(value) && typeof value.type === 'string' && typeof value.id === 'string' && typeof value.authenticated === 'boolean' && isObjectLike(value.attributes);
}

/** authz's principal, then authn's: a link or service principal can stand in front of the credential's principal. */
export function principalsOf(store: object): Principal[] {
  return ['Principal', 'AuthnPrincipal'].map((key) => readStore(store, key)).filter(isPrincipal);
}
