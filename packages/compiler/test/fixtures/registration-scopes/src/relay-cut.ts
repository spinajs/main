declare function registerConfigurationSchema(schema: object): void;
export function g(o: any): void {
  r(o);
}
export function r(q: any): void {
  h(q.a.b.c.d.e);
}
export function h(p: any): void {
  registerConfigurationSchema(p);
  if (p.more) g(p);
}
export function w(o: any): void {
  g(o);
}
export function callers(): void {
  g({ a: { b: { c: { d: { e: { notAnId: 1 } } } } } });
  w({ a: { b: { c: { d: { e: { notAnId: 2 } } } } } });
  r({ a: { b: { c: { d: { e: { notAnId: 3 } } } } } });
  h({ notAnId: 4 });
}
