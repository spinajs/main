declare function registerConfigurationSchema(schema: object): void;

export function rot(a: object, b: object, c: object, d: object, e: object): void {
  registerConfigurationSchema(e);
  if (Math.random() > 1) rot(b, c, d, e, a);
}

export function caller(): void {
  rot({ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 });
}
