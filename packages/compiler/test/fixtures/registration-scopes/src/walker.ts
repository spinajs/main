declare function registerConfigurationSchema(schema: object): void;
export function reg(s: any): void { registerConfigurationSchema(s); }
export function walk(o: any): void {
  registerConfigurationSchema(o);
  reg(o.q1.q2.q3.q4.q5.q6);
  walk(o.p1);
  walk(o.p2);
  walk(o.p3);
  walk(o.p4);
}
export function caller(): void { walk({ p1: { notAnId: 1 } }); }
export function deepCaller(): void { walk({ p1: { p2: { p3: { p4: { p1: { notAnId: 2 } } } } } }); }
export function longStep(o: any): void {
  registerConfigurationSchema(o);
  if (o.a) longStep(o.a.b.c.d.e);
}
export function longStepCaller(): void { longStep({ a: { b: { c: { d: { e: { notAnId: 3 } } } } } }); }
