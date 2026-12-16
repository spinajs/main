declare function registerConfigurationSchema(schema: object): void;
interface Plugin { config: { schemas: object[] } }
export function deep(options: { modules: Plugin[] }): void {
  for (const m of options.modules) for (const s of m.config.schemas) registerConfigurationSchema(s);
}
export function load(options: { modules: Plugin[] }, n: number): void {
  deep(options);
  if (n > 0) load(options, n - 1);
}
export function first(options: { modules: Plugin[] }, n: number): void {
  deep(options);
  if (n > 0) second(options, n - 1);
}
export function second(options: { modules: Plugin[] }, n: number): void {
  first(options, n);
}
export function callers(): void {
  load({ modules: [{ config: { schemas: [{ notAnId: 1 }] } }] }, 1);
  first({ modules: [{ config: { schemas: [{ notAnId: 2 }] } }] }, 1);
  second({ modules: [{ config: { schemas: [{ notAnId: 3 }] } }] }, 1);
}
