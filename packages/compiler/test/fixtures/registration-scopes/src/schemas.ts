import { DI } from '@spinajs/di';

declare function registerConfigurationSchema(schema: object): void;
declare function makeSchema(): object;

interface Options {
  schemas?: object[];
}

export function forward(schema: object): void {
  registerConfigurationSchema(schema);
}

export function forwardToContainer(schema: object): void {
  DI.register(schema).asValue('__configurationSchema__');
}

export function forwardEach(options: Options): void {
  for (const schema of options.schemas ?? []) {
    DI.register(schema).asValue('__configurationSchema__');
  }
}

export function buildsOwn(): void {
  const built = makeSchema();
  registerConfigurationSchema(built);
  for (const each of [makeSchema()]) registerConfigurationSchema(each);
}

export function withDefault(schema: object = { notAnId: 1 }): void {
  registerConfigurationSchema(schema);
}

export function forwardTwice(schema: object): void {
  forward(schema);
}

export function callers(): void {
  forward({ notAnId: 2 });
  forward({ $id: 'spinajs/scopes', $configurationModule: 'scopes', type: 'object' });
  forwardTwice({ notAnId: 3 });
  forwardEach({ schemas: [{ notAnId: 4 }] });
  forwardEach({});
}
