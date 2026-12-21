import type { QueryScope } from '../interfaces.js';

/** Binds the methods of `scope`, those of its parent classes included, to `builder`. */
export function bindScopes(builder: object, scope: QueryScope | undefined): void {
  if (!scope) return;

  for (let proto: unknown = Object.getPrototypeOf(scope); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      // read from the scope, not from `proto`: the most derived method wins
      const method: unknown = Reflect.get(scope, name);
      if (name !== 'constructor' && typeof method === 'function') {
        Reflect.set(builder, name, method.bind(builder));
      }
    }
  }
}
