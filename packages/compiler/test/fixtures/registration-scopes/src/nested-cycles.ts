declare function registerConfigurationSchema(schema: object): void;

export function caller(): void {
  f0({ n: 1 }, { n: 2 }, { n: 3 });
  f1({ n: 1 }, { n: 2 }, { n: 3 });
  f2({ n: 1 }, { n: 2 }, { n: 3 });
  f3({ n: 1 }, { n: 2 }, { n: 3 });
  f4({ n: 1 }, { n: 2 }, { n: 3 });
}

export function f0(a: object, b: object, c: object): void {
  if (Math.random() > 1) f4(a, b, c);
  void a; void b; void c;
}

export function f1(a: object, b: object, c: object): void {
  if (Math.random() > 1) f4(c, b, b);
  void a; void b; void c;
}

export function f2(a: object, b: object, c: object): void {
  if (Math.random() > 1) f3(b, b, b);
  if (Math.random() > 1) f3(b, c, b);
  if (Math.random() > 1) f1(c, a, b);
  if (Math.random() > 1) f0(a, a, b);
  void a; void b; void c;
}

export function f3(a: object, b: object, c: object): void {
  if (Math.random() > 1) f0(c, b, b);
  if (Math.random() > 1) f2(a, b, b);
  registerConfigurationSchema(a);
  if (Math.random() > 1) f3(c, c, b);
  void a; void b; void c;
}

export function f4(a: object, b: object, c: object): void {
  if (Math.random() > 1) f3(c, b, c);
  if (Math.random() > 1) f3(c, b, b);
  if (Math.random() > 1) f4(b, c, c);
  if (Math.random() > 1) f0(c, a, c);
  void a; void b; void c;
}

