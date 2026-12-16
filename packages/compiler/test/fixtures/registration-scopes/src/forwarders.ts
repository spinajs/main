declare function registerConfigurationSchema(schema: object): void;
declare const pair: [string, object];

const GOOD = { $id: 'spinajs/forwarded', $configurationModule: 'forwarded', type: 'object' };

export function defaultList(schemas: object[] = []): void {
  for (const schema of schemas) registerConfigurationSchema(schema);
}

export function badDefault(schema: object = { notAnId: 1 }): void {
  registerConfigurationSchema(schema);
}

export function optional(name: string, schema?: object): void {
  if (schema) registerConfigurationSchema(schema);
  void name;
}

export function second(name: string, schema: object): void {
  registerConfigurationSchema(schema);
  void name;
}

export function rest(...schemas: object[]): void {
  for (const schema of schemas) registerConfigurationSchema(schema);
}

export function overloaded(schema: object): void;
export function overloaded(schema: object, note: string): void;
export function overloaded(schema: object): void {
  registerConfigurationSchema(schema);
}

export function recursive(schema: object, depth: number): void {
  if (depth > 0) recursive(schema, depth - 1);
  registerConfigurationSchema(schema);
}

export function cycleA(schema: object): void {
  cycleB(schema);
}

export function cycleB(schema: object): void {
  if (Math.random() > 1) cycleA(schema);
  registerConfigurationSchema(schema);
}

interface Nested {
  inner?: Nested;
}

export function nestedA(options: Nested): void {
  nestedB(options);
  registerConfigurationSchema(options);
}

export function nestedB(options: Nested): void {
  if (options.inner) nestedA(options.inner);
}

export function one(options: { schema: object }): void {
  registerConfigurationSchema(options.schema);
}

export class Holder {
  public constructor(schema: object) {
    registerConfigurationSchema(schema);
  }
}

export class Registry {
  public add(schema: object): void {
    registerConfigurationSchema(schema);
  }

  public boot(): void {
    this.add({ notAnId: 2 });
  }
}

export function callers(): void {
  defaultList([{ notAnId: 3 }]);
  defaultList();
  badDefault();
  optional('x');
  optional('x', { notAnId: 4 });
  second(...pair, { notAnId: 5 });
  rest(GOOD, { notAnId: 6 });
  overloaded({ notAnId: 7 });
  recursive({ notAnId: 8 }, 1);
  cycleA({ notAnId: 9 });
  cycleB({ notAnId: 10 });
  const schema = { $id: 'spinajs/forwarded', $configurationModule: 'forwarded', type: 'object' };
  one({ schema });
  new Holder({ notAnId: 11 });
  [{ notAnId: 12 }].forEach((s) => {
    registerConfigurationSchema(s);
  });
  defaultList([...[GOOD], { notAnId: 13 }]);
  nestedA({ inner: { inner: {} } });
}

interface Plugin {
  config: { schemas: object[] };
}

export function deep(options: { modules: Plugin[] }): void {
  for (const m of options.modules) for (const s of m.config.schemas) registerConfigurationSchema(s);
}

export function outer(schema: object): void {
  one({ schema });
}

export const concise = (schema: object): void => registerConfigurationSchema(schema);

export function moreCallers(): void {
  deep({ modules: [{ config: { schemas: [{ notAnId: 14 }, { $id: 'spinajs/deep', $configurationModule: 'deep', type: 'object' }] } }] });
  outer({ notAnId: 15 });
  concise({ notAnId: 16 });
  [{ notAnId: 17 }].forEach((s) => registerConfigurationSchema(s));
}

export function wrapList(schemas: object[]): void {
  defaultList(schemas);
}

export function wrapOne(options: { schema: object }): void {
  one(options);
}

export function wrapperCallers(): void {
  wrapList([{ notAnId: 18 }]);
  wrapOne({ schema: { notAnId: 19 } });
}

export function parenthesized(): void {
  [{ notAnId: 20 }].forEach((s) => (registerConfigurationSchema(s)));
}

export function deepCycle(options: { modules: Plugin[] }): void {
  for (const m of options.modules) for (const s of m.config.schemas) registerConfigurationSchema(s);
  if (Math.random() > 1) deepCycle(options);
}

export function deepCycleCaller(): void {
  deepCycle({ modules: [{ config: { schemas: [{ notAnId: 21 }] } }] });
}

export function wrapDeep(options: { modules: Plugin[] }): void {
  deep(options);
}

export function wrapDeepCaller(): void {
  wrapDeep({ modules: [{ config: { schemas: [{ notAnId: 22 }] } }] });
}
