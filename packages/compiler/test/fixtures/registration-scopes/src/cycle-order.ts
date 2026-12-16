declare function registerConfigurationSchema(schema: object): void;

export function second(schema: object, n: number): void {
  first(schema, n);
}

export function first(schema: object, n: number): void {
  if (n > 0) second(schema, n - 1);
  registerConfigurationSchema(schema);
}

export function wrap(schema: object): void {
  second(schema, 1);
}

export function callers(): void {
  first({ notAnId: 1 }, 1);
  second({ notAnId: 2 }, 1);
  wrap({ notAnId: 3 });
  wrap({ $id: 'spinajs/wrapped', $configurationModule: 'wrapped', type: 'object' });
}

export function freeze(value: object): void {
  for (const inner of Object.values(value)) if (typeof inner === 'object' && inner !== null) freeze(inner);
}

export function freezeCaller(): void {
  freeze({ notAnId: 4 });
}
