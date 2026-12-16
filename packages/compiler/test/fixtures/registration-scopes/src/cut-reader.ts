declare function registerConfigurationSchema(schema: object): void;
export function h(o: any): void {
  registerConfigurationSchema(o.s);
  k(o);
}
export function k(o: any): void {
  h(o.s);
}
export function g(o: any): void {
  h(o);
}
export function callers(): void {
  g({ s: { s: { s: { s: { s: { s: { notAnId: 6 } } } } } } });
  h({ s: { s: { s: { s: { s: { s: { notAnId: 7 } } } } } } });
}
