declare function registerConfigurationSchema(schema: object): void;

export function caller(): void {
  f0({ n: 1 }, { n: 2 }, { n: 3 });
  f1({ n: 1 }, { n: 2 }, { n: 3 });
  f2({ n: 1 }, { n: 2 }, { n: 3 });
  f3({ n: 1 }, { n: 2 }, { n: 3 });
  f4({ n: 1 }, { n: 2 }, { n: 3 });
  f5({ n: 1 }, { n: 2 }, { n: 3 });
}

export function f0(a: object, b: object, c: object): void {
  if (Math.random() > 1) f4(c, b, a);
  if (Math.random() > 1) f0(a, c, b);
  registerConfigurationSchema(a);
  if (Math.random() > 1) f3(b, a, c);
  void a; void b; void c;
}

export function f1(a: object, b: object, c: object): void {
  if (Math.random() > 1) f5(a, c, a);
  if (Math.random() > 1) f1(c, a, c);
  void a; void b; void c;
}

export function f2(a: object, b: object, c: object): void {
  registerConfigurationSchema(b);
  if (Math.random() > 1) f5(a, b, c);
  void a; void b; void c;
}

export function f3(a: object, b: object, c: object): void {
  if (Math.random() > 1) f1(c, b, c);
  registerConfigurationSchema(a);
  registerConfigurationSchema(b);
  void a; void b; void c;
}

export function f4(a: object, b: object, c: object): void {
  registerConfigurationSchema(c);
  if (Math.random() > 1) f1(c, b, b);
  if (Math.random() > 1) f1(c, b, c);
  void a; void b; void c;
}

export function f5(a: object, b: object, c: object): void {
  if (Math.random() > 1) f1(b, c, c);
  if (Math.random() > 1) f2(a, c, c);
  if (Math.random() > 1) f1(c, b, b);
  if (Math.random() > 1) f1(a, b, c);
  void a; void b; void c;
}

