declare function registerConfigurationSchema(schema: object): void;
export function h(p: any, n: number): void {
  registerConfigurationSchema(p.a.b.c.d.e);
  if (n > 0) g(p, n - 1);
}
export function g(o: any, n: number): void {
  h(o.v.w.x.y.z, n);
}
export function w(o: any): void {
  g(o, 1);
}
export function callers(): void {
  g({ v: { w: { x: { y: { z: { a: { b: { c: { d: { e: { notAnId: 1 } } } } } } } } } } }, 1);
  w({ v: { w: { x: { y: { z: { a: { b: { c: { d: { e: { notAnId: 2 } } } } } } } } } } });
  h({ a: { b: { c: { d: { e: { notAnId: 3 } } } } } }, 1);
  w({ v: { w: { x: { y: { z: { a: { b: { c: { d: { e: { $id: 'spinajs/cut-empty', $configurationModule: 'cut-empty', type: 'object' } } } } } } } } } } });
}
