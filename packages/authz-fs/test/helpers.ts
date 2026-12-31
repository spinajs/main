import { configurationOf } from '@spinajs/authz-testing';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

/** A Configuration without files or sources: only the registered schemas validate and default it. */
export const FakeConfiguration = configurationOf({});

/** A child of the root holding a FakeConfiguration with `authz.fs` set to `fs`. */
export async function configuredChild(fs: unknown): Promise<IContainer> {
  const child = DI.child();
  child.register(FakeConfiguration).as(Configuration);
  const configuration = (await child.resolve(Configuration)) as Configuration;
  if (fs !== undefined) configuration.set(['authz', 'fs'], fs);
  return child;
}
