import { CONFIGURATION_SCHEMA, Configuration, registerConfigurationSchema } from '@spinajs/configuration';
import type { IConfigurationSchema } from '@spinajs/configuration';
import type { IContainer } from '@spinajs/di';

import { AuthzConfigError } from '../contracts/errors.js';

type RegisteredSchema = IConfigurationSchema & { readonly $id?: string; readonly properties?: object };

/**
 * Checks and defaults the configuration section a model named `name` reads, `authz.<name>`, with `base`, the schema of
 * the model's default section. Registered where the Configuration is, not in the domain's container, so a reload and a
 * later `set()` apply the schema too and domains share one registration. Returns the path of the section.
 * @throws AuthzConfigError when another schema covers the section
 * @throws InvalidConfiguration when the section is refused
 */
export function registerModelConfiguration(base: IConfigurationSchema & { readonly $id: string }, name: string, container: IContainer): string {
  // The host reads the name as one key, so a dot in it must not split the path.
  const section = /[.[\]]/.test(name) ? `authz[${JSON.stringify(name)}]` : `authz.${name}`;
  const own = section === base.$configurationModule ? base : { ...base, $id: `${base.$id}/${encodeURIComponent(name)}`, $configurationModule: section, description: `Configuration of the authz model ${JSON.stringify(name)}` };

  const registered: RegisteredSchema[] = [];
  for (let c: IContainer | undefined = container; c; c = c.Parent) registered.push(...((c.Cache.get(CONFIGURATION_SCHEMA.key, false) ?? []) as RegisteredSchema[]));
  const covers = (s: RegisteredSchema): boolean => s.$configurationModule === section || s.$configurationModule.startsWith(`${section}.`) || (s.$configurationModule === 'authz' && Object.hasOwn(s.properties ?? {}, name));
  const other = registered.find((s) => s.$id !== own.$id && covers(s));
  if (other) throw new AuthzConfigError(`${section} is covered by the configuration schema ${other.$id ?? other.$configurationModule}, so no model can be named ${JSON.stringify(name)}`);

  let owner = container;
  while (owner.Parent && !owner.Registry.ownsRegistration(Configuration)) owner = owner.Parent;
  // Ajv refuses a second object with an $id it has compiled, and a child Configuration compiles its ancestors' schemas.
  registerConfigurationSchema(registered.find((s) => s.$id === own.$id) ?? own, owner);
  return section;
}
