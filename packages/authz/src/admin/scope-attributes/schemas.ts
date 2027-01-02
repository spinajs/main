import { Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import type { ErrorObject, ValidateFunction } from 'ajv';
import { isPlainObject, isStrictPlainObject, quote as q } from '@spinajs/util';
import { describeError } from '../../describe.js';
import { AuthzConfigError } from '../../contracts/errors.js';
import type { ScopeAttributeSchema } from '../../contracts/adapter.js';
import type { ResourceType } from '../../contracts/principal.js';
import { AuthzContributor, collectContributions } from '../../host/contributor.js';
import type { AuthzContribution } from '../../host/contributor.js';
import { validatorOf } from '../../schemas/compile.js';

/**
 * Schemas are JSON schemas for ajv 8 in strict mode: an unknown keyword or any `format` makes them fail to
 * compile (AuthzConfigError), because no formats are registered.
 *
 * Contributes `authz.scopes.attributes` (`{ [scopeType]: { schema, defaults } }`) as scope attribute schemas
 * of every domain, so the engine's defaults and AuthzAdmin's validation read the same schemas. It reads the
 * configuration on every call and never touches AuthzService (it runs during the service's boot).
 */
@Singleton()
@Injectable(AuthzContributor)
export class ConfigScopeAttributeSchemas extends AuthzContributor {
  @Config('authz.scopes.attributes')
  protected Attributes: Readonly<Record<string, { readonly schema: object; readonly defaults: Readonly<Record<string, unknown>> }>> | null | undefined;

  async contribute(_domain: string): Promise<AuthzContribution> {
    const section = this.Attributes;
    if (section === undefined || section === null) return {};
    return { scopeAttributeSchemas: Object.entries(section).map(([scopeType, { schema, defaults }]) => ({ scopeType, schema, defaults })) };
  }
}

/** The scope attribute schemas every AuthzContributor of `container` gives `domain`, by scope type (what the host collects). */
export async function contributedSchemas(container: IContainer, domain: string, where: string): Promise<ReadonlyMap<ResourceType, ScopeAttributeSchema>> {
  const out = new Map<ResourceType, ScopeAttributeSchema>();
  for (const contribution of await collectContributions(container, domain, where)) {
    for (const s of (contribution.scopeAttributeSchemas ?? []) as unknown[]) {
      if (!isPlainObject(s) || typeof s.scopeType !== 'string' || s.scopeType === '') throw new AuthzConfigError(`${where}: a contributor gave a scope attribute schema without a scopeType`);
      if (!isPlainObject(s.schema)) throw new AuthzConfigError(`${where}: the scope attribute schema for ${q(s.scopeType)} has no schema object`);
      if (!isStrictPlainObject(s.defaults)) throw new AuthzConfigError(`${where}: the defaults of the scope attribute schema for ${q(s.scopeType)} must be a plain object`);
      if (out.has(s.scopeType)) throw new AuthzConfigError(`${where}: two scope attribute schemas for type ${q(s.scopeType)}`);
      out.set(s.scopeType, s as unknown as ScopeAttributeSchema);
    }
  }
  return out;
}

/** The validator of a scope attribute schema; one that does not compile is a configuration error naming the scope type. */
export function schemaValidator(schema: object, scopeType: string): ValidateFunction {
  try {
    return validatorOf(schema);
  } catch (e) {
    throw new AuthzConfigError(`the scope attribute schema for ${q(scopeType)} does not compile: ${describeError(e)}`, { cause: e });
  }
}

/** The dot path an ajv error points at, with the property a `required` or `additionalProperties` error names. */
export function errorPath(e: ErrorObject): string {
  const segments =
    e.instancePath === ''
      ? []
      : e.instancePath
          .slice(1)
          .split('/')
          .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  const params = e.params as Record<string, unknown>;
  if (e.keyword === 'required' && typeof params.missingProperty === 'string') segments.push(params.missingProperty);
  if (e.keyword === 'additionalProperties' && typeof params.additionalProperty === 'string') segments.push(params.additionalProperty);
  if (e.keyword === 'dependentRequired' && typeof params.missingProperty === 'string') segments.push(params.missingProperty);
  return segments.join('.');
}
