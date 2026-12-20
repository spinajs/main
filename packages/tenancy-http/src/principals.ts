import type { Principal } from '@spinajs/principal';

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

// The store's keys of other packages (authz, authn) are not in this package's types: they are read by name and checked.
export const readStore = (store: object, key: string): unknown => Reflect.get(store, key) as unknown;

function isPrincipal(value: unknown): value is Principal {
  return isObject(value) && typeof value.type === 'string' && typeof value.id === 'string' && typeof value.authenticated === 'boolean' && isObject(value.attributes);
}

/** authz's principal, then authn's: a link or service principal can stand in front of the credential's principal. */
export function principalsOf(store: object): Principal[] {
  return ['Principal', 'AuthnPrincipal'].map((key) => readStore(store, key)).filter(isPrincipal);
}
