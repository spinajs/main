/* eslint-disable */
declare function registerConfigurationSchema(schema: object): void;

export function caller(): void {
  f0({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
  f1({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
  f2({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
  f3({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
  f4({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
  f5({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
  f6({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
  f7({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
  f8({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });
}

export function f0(a: any, b: any, c: any): void {
  if (Math.random() > 1) f5(c, c, a);
  void a; void b; void c;
}

export function f1(a: any, b: any, c: any): void {
  if (Math.random() > 1) f4(b, b, { s: a });
  if (Math.random() > 1) f4(b, { s: b }, c);
  if (Math.random() > 1) f5(a, c, c);
  void a; void b; void c;
}

export function f2(a: any, b: any, c: any): void {
  if (Math.random() > 1) f2(c, b, a);
  if (Math.random() > 1) f5(b, c.s, { s: c });
  if (Math.random() > 1) f8(c.s, a.s, a);
  registerConfigurationSchema(b);
  void a; void b; void c;
}

export function f3(a: any, b: any, c: any): void {
  if (Math.random() > 1) f6(b, c, c);
  if (Math.random() > 1) f0({ s: b }, b, b);
  registerConfigurationSchema(c);
  void a; void b; void c;
}

export function f4(a: any, b: any, c: any): void {
  if (Math.random() > 1) f6(a.s, c, c);
  if (Math.random() > 1) f3({ s: c }, b, a);
  void a; void b; void c;
}

export function f5(a: any, b: any, c: any): void {
  if (Math.random() > 1) f1(a.s, c, a);
  if (Math.random() > 1) f0({ s: a }, b, { s: b });
  if (Math.random() > 1) f4({ s: a }, { s: c }, c);
  void a; void b; void c;
}

export function f6(a: any, b: any, c: any): void {
  if (Math.random() > 1) f2(b, a.s, a);
  if (Math.random() > 1) f1(b.s, c, { s: b });
  void a; void b; void c;
}

export function f7(a: any, b: any, c: any): void {
  if (Math.random() > 1) f4(a, { s: a }, { s: c });
  if (Math.random() > 1) f7(a, b, a);
  void a; void b; void c;
}

export function f8(a: any, b: any, c: any): void {
  if (Math.random() > 1) f3(c, b, b);
  if (Math.random() > 1) f0(b, b, a);
  if (Math.random() > 1) f4({ s: c }, b, { s: a });
  void a; void b; void c;
}

