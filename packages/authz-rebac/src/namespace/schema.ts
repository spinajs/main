import { AuthzConfigError } from '@spinajs/authz';
import { CONFIGURATION_SCHEMA, Configuration, registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import type { IConfigurationSchema } from '@spinajs/configuration';
import { Bootstrapper, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

/** The tuple stores `authz.<model>.store` may name. */
export const REBAC_STORE_NAMES = Object.freeze(['DbTupleStore', 'MemoryTupleStore'] as const);
export const REBAC_DEFAULT_STORE = 'DbTupleStore';
export const REBAC_DEFAULT_LIMITS = Object.freeze({ maxDepth: 8, maxCalls: 10_000 });

const name = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_.-]*$' };

// propertyNames closes each form: with additionalProperties: false the configuration's removeAdditional deletes the key of every other form.
const rewrite = {
  description: "A rewrite: 'relation', 'tupleset->relation', or { computed } | { tupleToUserset } | { union } | { intersection } | { exclusion }",
  oneOf: [
    { type: 'string', minLength: 1 },
    { type: 'object', required: ['computed'], propertyNames: { enum: ['computed'] }, properties: { computed: name } },
    { type: 'object', required: ['tupleToUserset'], propertyNames: { enum: ['tupleToUserset'] }, properties: { tupleToUserset: { type: 'object', required: ['tupleset', 'computed'], additionalProperties: false, properties: { tupleset: name, computed: name } } } },
    { type: 'object', required: ['union'], propertyNames: { enum: ['union'] }, properties: { union: { type: 'array', minItems: 1 } } },
    { type: 'object', required: ['intersection'], propertyNames: { enum: ['intersection'] }, properties: { intersection: { type: 'array', minItems: 1 } } },
    { type: 'object', required: ['exclusion'], propertyNames: { enum: ['exclusion'] }, properties: { exclusion: { type: 'object', required: ['base', 'subtract'], additionalProperties: false, properties: { base: {}, subtract: {} } } } },
  ],
};

// A literal, so the compiler can read it. The model checks the namespaces again when it compiles them.
export const AUTHZ_REBAC_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz-rebac.configuration.schema.json',
  $configurationModule: 'authz.rebac',
  description: 'ReBAC configuration (authz.rebac.*)',
  type: 'object',
  properties: {
    store: { type: 'string', enum: [...REBAC_STORE_NAMES], default: REBAC_DEFAULT_STORE },
    limit: {
      type: 'object',
      default: {},
      additionalProperties: false,
      properties: {
        maxDepth: { type: 'integer', minimum: 1, default: REBAC_DEFAULT_LIMITS.maxDepth },
        maxCalls: { type: 'integer', minimum: 1, default: REBAC_DEFAULT_LIMITS.maxCalls },
      },
    },
    namespaces: {
      type: 'object',
      default: {},
      propertyNames: name,
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        properties: {
          relations: { type: 'object', propertyNames: name, additionalProperties: { type: 'array', items: { type: 'string', minLength: 1 } } },
          permissions: { type: 'object', propertyNames: name, additionalProperties: rewrite },
        },
      },
    },
    permissions: { type: 'object', default: {}, additionalProperties: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_.-]*#[A-Za-z_][A-Za-z0-9_.-]*$' } },
    caveats: {
      type: 'object',
      default: {},
      propertyNames: name,
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['params', 'expr'],
        properties: {
          params: { type: 'object', additionalProperties: { enum: ['string', 'int', 'double', 'bool', 'timestamp', 'ipaddress', 'list<string>'] } },
          expr: { type: 'object' },
        },
      },
    },
  },
};

registerConfigurationSchemaAtImport(AUTHZ_REBAC_CONFIGURATION_SCHEMA);

// One object per name: Ajv refuses a second schema object with an $id it has compiled.
const schemas = new Map<string, typeof AUTHZ_REBAC_CONFIGURATION_SCHEMA>([['rebac', AUTHZ_REBAC_CONFIGURATION_SCHEMA]]);

/** AUTHZ_REBAC_CONFIGURATION_SCHEMA for the section a model named `name` reads, `authz.<name>`. */
export function rebacConfigurationSchema(name: string): typeof AUTHZ_REBAC_CONFIGURATION_SCHEMA {
  let schema = schemas.get(name);
  if (schema === undefined) {
    schema = {
      ...AUTHZ_REBAC_CONFIGURATION_SCHEMA,
      $id: `spinajs/authz-rebac.${encodeURIComponent(name)}.configuration.schema.json`,
      // The host reads the name as one key, so a dot in it must not split the path.
      $configurationModule: /[.[\]]/.test(name) ? `authz[${JSON.stringify(name)}]` : `authz.${name}`,
      description: `ReBAC configuration of the model ${JSON.stringify(name)}`,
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
export function registerRebacConfigurationSchema(name: string, container: IContainer): void {
  const schema = rebacConfigurationSchema(name);
  const section = schema.$configurationModule;
  for (let c: IContainer | undefined = container; c; c = c.Parent) {
    for (const s of (c.Cache.get(CONFIGURATION_SCHEMA.key, false) ?? []) as (IConfigurationSchema & { $id?: string; properties?: object })[]) {
      const covers = s.$configurationModule === section || s.$configurationModule.startsWith(`${section}.`) || (s.$configurationModule === 'authz' && Object.hasOwn(s.properties ?? {}, name));
      if (covers && s.$id !== schema.$id) throw new AuthzConfigError(`${section} is covered by the configuration schema ${s.$id ?? s.$configurationModule}, so no RebacModel can be named ${JSON.stringify(name)}`);
    }
  }
  let owner = container;
  while (owner.Parent && !owner.Registry.ownsRegistration(Configuration)) owner = owner.Parent;
  registerConfigurationSchema(schema, owner);
}

@Injectable(Bootstrapper)
export class RebacConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(AUTHZ_REBAC_CONFIGURATION_SCHEMA);
  }
}
