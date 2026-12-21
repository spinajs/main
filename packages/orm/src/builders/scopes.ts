export interface IScopedBuilder {
  QueryScopes: unknown;
}

/** Binds the methods of `scope`, those of its parent classes included, to `builder`, and keeps it for the groups and copies of the builder. */
export function bindScopes(builder: IScopedBuilder, scope: unknown): void {
  if (typeof scope !== 'object' || scope === null) return;

  builder.QueryScopes = scope;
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
