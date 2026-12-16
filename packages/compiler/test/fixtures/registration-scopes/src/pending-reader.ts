declare function registerConfigurationSchema(schema: object): void;

export function callers(): void {
  head({ notAnId: 1 }, { notAnId: 2 });
  reader({ notAnId: 3 }, { notAnId: 4 });
}

export function head(a: object, b: object): void {
  member(a, b);
  reader(a, b);
}

export function member(a: object, b: object): void {
  registerConfigurationSchema(a);
  head(b, b);
}

export function reader(a: object, b: object): void {
  member(a, b);
}
