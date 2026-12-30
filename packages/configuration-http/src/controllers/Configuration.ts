import { BaseController, BasePath, Body, Get, Ok, OnError, Param, Patch, Query, ServerError } from '@spinajs/http';
import { Access, CurrentPrincipal, decisionFields } from '@spinajs/authz-http';
import { AuthzDomains, SYSTEM, authz, authzStorage, compileFieldGlobs } from '@spinajs/authz';
import type { Permission, Principal } from '@spinajs/authz';
import { Config } from '@spinajs/configuration';
import { InvalidArgument, ResourceNotFound } from '@spinajs/exceptions';
import { Autoinject } from '@spinajs/di';
import { DataValidator, ValidationFailed } from '@spinajs/validation';
import { DbConfig } from '@spinajs/configuration-db-source';
import '@spinajs/authz-orm';
import { Log, Logger } from '@spinajs/log';
import { UpdateConfigDto } from '../dto/update-config-dto.js';
import { SchemaCompileError, validateEntryValue } from '../validation.js';
import { formatBodyErrors } from '../error-messages.js';
import { ConfigurationUpdateRefused } from '../errors.js';
import { updateEntry } from '../write.js';
import { requestScope } from '../scope.js';
// Registers the access resource and the system-principal opt-in for an app that never imports the package entry. The
// controller scan imports this file after the configuration boot, so its bootstrapper runs only when the app's entry runs
// the pending bootstrappers after that scan.
import '../bootstrap.js';

/**
 * Serializes an entry for the api. `DbConfig.dehydrate()` emits only the declared
 * columns with Value / Default in their canonical stored form ( numbers as "10",
 * booleans as "true"/"false", dates / times as ISO 8601 etc. ) produced by the
 * DbConfigValueConverter, and Meta already parsed into an object by its @Json
 * converter. An update does not take a number's string form back: it needs the JSON
 * type of the entry ( 10 ); a boolean entry also takes "true" / "false".
 */
function present(entry: DbConfig) {
  const out = entry.dehydrate() as Record<string, unknown>;
  out.Meta = entry.Meta ?? null;
  return out;
}

function entryRef(entry: DbConfig) {
  return { type: 'configuration', id: String(entry.Id) };
}

/**
 * HTTP api for database stored configuration values.
 *
 * Exposes read and update operations over the `configuration` table managed by
 * `@spinajs/configuration-db-source`. Entries themselves are created by code
 * that exposes config options ( `expose: true` ), so this api intentionally does
 * NOT allow creating or deleting arbitrary entries - only tuning their values.
 *
 * Writes are persisted to the database only. The running application picks up
 * the change through the db-source watch poll, and only for entries with
 * `Watch = true`.
 *
 * It serves the shared rows (`Scope` `'shared'`), and answers 403 (`ConfigScopeRefused`) to a request that reads a
 * configuration branch.
 *
 * @tags Configuration
 */
@BasePath('configuration')
export class ConfigurationController extends BaseController {
  @Autoinject()
  protected Validator!: DataValidator;

  @Logger('configuration-http')
  protected Log!: Log;

  @Config('authz')
  protected Authz: unknown;

  @Autoinject(AuthzDomains)
  protected Domains!: AuthzDomains;

  /**
   * List configuration entries
   * Returns all database stored configuration entries, optionally filtered by group.
   * @security cookieAuth
   * @param group Optional group name to filter entries by
   * @response 200 List of configuration entries
   * @response 400 A group filter from a caller who may not read Group
   * @response 401 Unauthorized — valid session required
   * @response 403 Forbidden — configuration:read permission required
   */
  @Get('/')
  @Access('configuration:read', { fields: 'filter' })
  public async list(@Query() group?: string) {
    const scope = requestScope();
    if (group && !this.reads('Group')) {
      throw new InvalidArgument("Column 'Group' is not answered by this list, so it cannot be filtered on", 'Group');
    }
    const query = (group ? DbConfig.where('Group', group) : DbConfig.query()).where('Scope', scope);
    // MySQL compares Scope without case, so the query alone could answer another spelling.
    const entries = (await query.accessible('configuration:read')).filter((e) => e.Scope === scope);
    return new Ok(entries.map((e) => present(e)));
  }

  /**
   * Get configuration entry
   * Returns a single configuration entry identified by its slug.
   * @security cookieAuth
   * @param slug Unique configuration entry slug
   * @response 200 Configuration entry
   * @response 401 Unauthorized — valid session required
   * @response 403 Forbidden — configuration:read permission required
   * @response 404 Configuration entry not found
   */
  @Get(':slug')
  @Access('configuration:read', { fields: 'filter' })
  public async get(@CurrentPrincipal() caller: Principal, @Param() slug: string) {
    const entry = await this.entryFor(caller, slug, ['configuration:read']);
    return new Ok(present(entry));
  }

  /**
   * Update configuration entry value
   * Updates the value ( and optionally default/watch flag ) of an existing entry.
   * Sending `Default` or `Watch` also needs `configuration:manage` on the entry.
   * The incoming value is validated against the entry `Type` and `Meta` constraints and,
   * when `@spinajs/validation` holds a schema whose `$id` equals the slug, against that schema.
   * Structural fields ( slug, group, type ) cannot be changed through this api.
   * @security cookieAuth
   * @param slug Unique configuration entry slug
   * @response 200 Updated configuration entry
   * @response 400 Problem document with `code` and `detail`: `configuration.invalid_body` for a body that breaks the schema, `configuration.invalid_value` for a value refused by the entry type, constraints or registered schema; `detail` names the broken constraint
   * @response 401 Unauthorized — valid session required
   * @response 403 Forbidden — configuration:update permission required, or configuration:manage for a body with Default or Watch
   * @response 404 Configuration entry not found
   * @response 500 Registered schema for this slug cannot be compiled
   */
  @Patch(':slug')
  @Access('configuration:update', { fields: 'filter' })
  @OnError(ValidationFailed, (err) => new ConfigurationUpdateRefused('configuration.invalid_body', formatBodyErrors(err.parameter)), { stages: ['arguments'] })
  public async update(@CurrentPrincipal() caller: Principal, @Param() slug: string, @Body() data: UpdateConfigDto) {
    // The response carries the entry, so updating it needs read too.
    const entry = await this.entryFor(caller, slug, ['configuration:read', 'configuration:update']);
    if (data.Default !== undefined || data.Watch !== undefined) {
      await authz().assert(caller, 'configuration:manage', entryRef(entry), entry);
    }

    try {
      const valueError = validateEntryValue(this.Validator, entry, 'Value', data.Value);
      if (valueError) {
        throw new ConfigurationUpdateRefused('configuration.invalid_value', valueError);
      }

      if (data.Default !== undefined) {
        const defaultError = validateEntryValue(this.Validator, entry, 'Default', data.Default);
        if (defaultError) {
          throw new ConfigurationUpdateRefused('configuration.invalid_value', defaultError);
        }
      }
    } catch (err) {
      if (err instanceof SchemaCompileError) {
        return this.schemaCompileError(err);
      }
      throw err;
    }

    // Assign the raw, validated value(s). The DbConfigValueConverter does all the
    // type-based coercion into the canonical stored form on update().
    entry.Value = data.Value as typeof entry.Value;
    if (data.Default !== undefined) {
      entry.Default = data.Default as typeof entry.Default;
    }

    if (data.Watch !== undefined) {
      entry.Watch = data.Watch;
    }

    await updateEntry(entry);

    return new Ok(present(entry));
  }

  /** Whether `fields: 'filter'` leaves `field` in the answer of the current request. */
  private reads(field: string): boolean {
    return compileFieldGlobs(decisionFields(this.Authz, this.Domains, authzStorage().getStore()?.AuthzDecision).read).allows(field);
  }

  /**
   * `DataValidator.hasSchema` compiles the schema lazily via ajv. A schema that
   * only passed the meta-schema check at startup ( see `@spinajs/validation` )
   * can still fail strict-mode compilation here, e.g. an unregistered `x-*`
   * keyword or format - logged and reported instead of falling back to
   * type-only validation, which would silently skip the constraints the admin
   * registered for this slug.
   */
  private schemaCompileError(err: SchemaCompileError): ServerError {
    this.Log.error({ error: err }, 'Configuration schema compilation failed');
    return new ServerError({ error: { message: `configuration schema '${err.Slug}' is invalid` } });
  }

  /** The shared entry by slug, loaded as SYSTEM, once `caller` holds each permission on it; otherwise 404, so slugs are not probed. */
  private async entryFor(caller: Principal, slug: string, permissions: readonly Permission[]): Promise<DbConfig> {
    const service = authz();
    const scope = requestScope();
    const entry = await service.runAs(SYSTEM, 'configuration-http:load', () => DbConfig.where('Slug', slug).where('Scope', scope).first());
    // MySQL compares Scope without case, so the query alone could answer another spelling.
    if (!entry || entry.Scope !== scope) throw new ResourceNotFound(`configuration entry ${slug} not found`);
    const ref = entryRef(entry);
    for (const permission of permissions) {
      if (!(await service.can(caller, permission, ref, entry))) throw new ResourceNotFound(`configuration entry ${slug} not found`);
    }
    return entry;
  }
}
