import { AuthzConfigError } from '@spinajs/authz';
import { CONFIGURATION_SCHEMA, Configuration, registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import type { IConfigurationSchema } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

/** The policy stores `authz.<model>.stores` may name (design §8.3). */
export const ABAC_STORE_NAMES = Object.freeze(['ConfigPolicyStore', 'DbPolicyStore'] as const);
export type AbacStoreName = (typeof ABAC_STORE_NAMES)[number];
export const ABAC_DEFAULT_STORES: readonly AbacStoreName[] = Object.freeze(['ConfigPolicyStore'] as const);
/** How often an AbacModel compares its stores' versions with its last load (`authz.<model>.cache.policiesCheckSeconds`). */
export const DEFAULT_POLICIES_CHECK_SECONDS = 60;

// A literal, so the compiler can read it. The model checks each policy when it loads it, because it compiles their conditions.
export const AUTHZ_ABAC_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-abac.configuration.schema.json',
  $configurationModule: 'authz.abac',
  description: 'ABAC configuration (authz.abac.*)',
  type: 'object',
  properties: {
    stores: { type: 'array', default: [...ABAC_DEFAULT_STORES], items: { type: 'string', enum: [...ABAC_STORE_NAMES] } },
    policies: { type: 'array', default: [], items: { type: 'object' } },
    cache: {
      type: 'object',
      default: {},
      properties: { policiesCheckSeconds: { type: 'number', minimum: 0, default: DEFAULT_POLICIES_CHECK_SECONDS } },
      // As authz.rbac.cache: coerceTypes would read a null as 0, which turns the check off.
      if: { properties: { policiesCheckSeconds: { const: null } }, required: ['policiesCheckSeconds'] },
      then: { properties: { policiesCheckSeconds: false } },
    },
    // Accepted only so the model's init can refuse it, naming its replacement.
    connection: {},
  },
};

registerConfigurationSchemaAtImport(AUTHZ_ABAC_CONFIGURATION_SCHEMA);

// One object per name: Ajv refuses a second schema object with an $id it has compiled.
const schemas = new Map<string, typeof AUTHZ_ABAC_CONFIGURATION_SCHEMA>([['abac', AUTHZ_ABAC_CONFIGURATION_SCHEMA]]);

/** AUTHZ_ABAC_CONFIGURATION_SCHEMA for the section a model named `name` reads, `authz.<name>`. */
export function abacConfigurationSchema(name: string): typeof AUTHZ_ABAC_CONFIGURATION_SCHEMA {
  let schema = schemas.get(name);
  if (schema === undefined) {
    schema = {
      ...AUTHZ_ABAC_CONFIGURATION_SCHEMA,
      $id: `spinajs/authz-abac.${encodeURIComponent(name)}.configuration.schema.json`,
      // The host reads the name as one key, so a dot in it must not split the path.
      $configurationModule: /[.[\]]/.test(name) ? `authz[${JSON.stringify(name)}]` : `authz.${name}`,
      description: `ABAC configuration of the model ${JSON.stringify(name)}`,
    };
    schemas.set(name, schema);
  }
  return schema;
}

/**
 * Checks and defaults the configuration section of a model named `name`. Registered where the Configuration is, not in
 * the domain's container, so a reload and a later `set()` apply the schema too and domains share one registration.
 * @throws AuthzConfigError when another schema covers the section
 * @throws InvalidConfiguration when the section is refused
 */
export function registerAbacConfigurationSchema(name: string, container: IContainer): void {
  const schema = abacConfigurationSchema(name);
  const section = schema.$configurationModule;
  for (let c: IContainer | undefined = container; c; c = c.Parent) {
    for (const s of (c.Cache.get(CONFIGURATION_SCHEMA.key, false) ?? []) as (IConfigurationSchema & { $id?: string; properties?: object })[]) {
      const covers = s.$configurationModule === section || s.$configurationModule.startsWith(`${section}.`) || (s.$configurationModule === 'authz' && Object.hasOwn(s.properties ?? {}, name));
      if (covers && s.$id !== schema.$id) throw new AuthzConfigError(`${section} is covered by the configuration schema ${s.$id ?? s.$configurationModule}, so no AbacModel can be named ${JSON.stringify(name)}`);
    }
  }
  let owner = container;
  while (owner.Parent && !owner.Registry.ownsRegistration(Configuration)) owner = owner.Parent;
  registerConfigurationSchema(schema, owner);
}

@Injectable(Bootstrapper)
export class AbacConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUTHZ_ABAC_CONFIGURATION_SCHEMA);
  }
}
