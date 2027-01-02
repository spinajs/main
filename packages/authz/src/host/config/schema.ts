import { AUTHZ_DEFAULTS } from './defaults.js';
import { ADMIN_DEFAULTS } from '../../admin/config.js';
import { PERMISSION_PATTERN } from '../../contracts/permission.js';
import { DOMAIN_NAME_PATTERN, ROOT_DOMAIN } from '../../contracts/service.js';
import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

const D = AUTHZ_DEFAULTS;

const stringList = { type: 'array', items: { type: 'string' } };

/**
 * A role name, in configuration and the users admin API alike. No leading digit or minus-digit and not true/false, so
 * coerceTypes cannot turn [5], [-1] or [true] into one; no edge whitespace, but an inner space stays (roles such as
 * 'Stock editor').
 */
export const ROLE_NAME_PATTERN = '^(?!(?:true|false)$)(?!-?\\d)\\S(?:.*\\S)?$';
/** The width of the role columns of authz_assignment and authz_rule_subject. */
export const ROLE_NAME_MAX_LENGTH = 128;
const ROLE_NAME = { type: 'string', pattern: ROLE_NAME_PATTERN, maxLength: ROLE_NAME_MAX_LENGTH };

// A default only at the root: inside authz.domains.<n> an unset key must stay unset, or the domain would stop inheriting it from its parent.
const rootDefault = (root: boolean, value: unknown): { default?: unknown } => (root ? { default: value } : {});

const combineEntry = (withDefault: boolean) => ({
  type: 'object',
  ...rootDefault(withDefault, {}),
  properties: {
    algorithm: { type: 'string', minLength: 1, ...rootDefault(withDefault, D.combine.default.algorithm) },
    models: stringList,
  },
  required: ['algorithm'],
});

const combine = (root: boolean) => ({
  type: 'object',
  ...rootDefault(root, {}),
  properties: {
    default: combineEntry(root),
    // An entry of one type names its algorithm: a missing one is refused, not guessed.
    types: { type: 'object', additionalProperties: combineEntry(false) },
  },
  required: ['default'],
});

const permissions = {
  type: 'object',
  additionalProperties: {
    type: 'object',
    properties: {
      description: { type: 'string' },
      fields: { type: 'boolean' },
      list: { type: 'boolean' },
      consistency: { type: 'string', enum: ['cached', 'fresh'] },
      types: stringList,
      implies: stringList,
    },
  },
};

// null turns off a section a shipped config sets (config merges never remove a key).
const scopes = {
  type: 'object',
  properties: {
    attributes: {
      type: ['object', 'null'],
      propertyNames: { minLength: 1 },
      additionalProperties: {
        type: 'object',
        properties: {
          schema: { type: 'object' },
          defaults: { type: 'object', default: {} },
        },
        required: ['schema'],
      },
    },
  },
};

const engine = (root: boolean) => ({
  type: 'object',
  ...rootDefault(root, {}),
  properties: {
    explain: { type: 'boolean', ...rootDefault(root, D.engine.explain) },
    modelTimeoutMs: { type: 'integer', minimum: 1, ...rootDefault(root, D.engine.modelTimeoutMs) },
    maxDelegation: { type: 'integer', minimum: 0, ...rootDefault(root, D.engine.maxDelegation) },
  },
});

const fields = (root: boolean) => ({
  type: 'object',
  ...rootDefault(root, {}),
  properties: {
    neverRead: { ...stringList, ...rootDefault(root, D.fields.neverRead) },
    write: {
      type: 'object',
      ...rootDefault(root, {}),
      properties: { mode: { type: 'string', enum: ['strip', 'reject'], ...rootDefault(root, D.fields.write.mode) } },
    },
  },
});

const cache = (root: boolean) => ({
  type: 'object',
  ...rootDefault(root, {}),
  properties: {
    maxEntries: { type: 'integer', minimum: 0, ...rootDefault(root, D.cache.maxEntries) },
    ttlSeconds: { type: 'number', minimum: 0, ...rootDefault(root, D.cache.ttlSeconds) },
  },
});

const audit = (root: boolean) => ({
  type: 'object',
  ...rootDefault(root, {}),
  properties: {
    denials: { type: 'boolean', ...rootDefault(root, D.audit.denials) },
    runAs: { type: 'boolean', ...rootDefault(root, D.audit.runAs) },
    unscoped: { type: 'boolean', ...rootDefault(root, D.audit.unscoped) },
    service: { type: 'string', minLength: 1 },
  },
});

const companions = { type: 'string', enum: ['allow', 'refuse'] };

const decisionLog = {
  type: 'object',
  default: {},
  properties: {
    mode: { type: 'string', enum: ['off', 'deny', 'sampled', 'all'], default: D.decisionLog.mode },
    allowSampleRate: { type: 'number', minimum: 0, maximum: 1, default: D.decisionLog.allowSampleRate },
    // No default: unset captures inputs outside production only.
    captureInputs: { type: 'boolean' },
    service: { type: 'string', minLength: 1 },
    batch: {
      type: 'object',
      default: {},
      properties: {
        size: { type: 'integer', minimum: 1, default: D.decisionLog.batch.size },
        flushMs: { type: 'integer', minimum: 0, default: D.decisionLog.batch.flushMs },
      },
    },
  },
};

/** A permission name as contracts/permission.ts accepts it. */
const permissionName = { type: 'string', pattern: PERMISSION_PATTERN.source };

const className = { type: 'string', minLength: 1 };

const guardSwitch = { type: 'boolean', default: true };
const notNull = { not: { const: null } };

const admin = {
  type: 'object',
  default: {},
  properties: {
    maxBatch: { type: 'integer', minimum: 1, default: ADMIN_DEFAULTS.maxBatch },
    backend: { ...className, default: ADMIN_DEFAULTS.backend },
    // { [kind or 'family.*']: permission | { [scopeType or '*']: permission } }
    permissions: {
      type: 'object',
      default: {},
      additionalProperties: { anyOf: [permissionName, { type: 'object', additionalProperties: permissionName }] },
    },
    guard: {
      type: 'object',
      properties: {
        service: className,
        privilegedPermission: permissionName,
        protectSystemRole: guardSwitch,
        preventEscalation: guardSwitch,
        preventSelfLockout: guardSwitch,
        preventLastPrivilegedRemoval: guardSwitch,
      },
      // coerceTypes would turn a null switch into false and so switch its guard off; allOf runs before properties coerces.
      allOf: [{ type: 'object', properties: { protectSystemRole: notNull, preventEscalation: notNull, preventSelfLockout: notNull, preventLastPrivilegedRemoval: notNull } }],
      // The self-lockout and last-holder checks need privilegedPermission unless both are off; an unset switch is on.
      if: { not: { properties: { preventSelfLockout: { const: false }, preventLastPrivilegedRemoval: { const: false } }, required: ['preventSelfLockout', 'preventLastPrivilegedRemoval'] } },
      then: { required: ['privilegedPermission'] },
    },
  },
};

// The root object stays open: sections such as authz.http or authz.rbac belong to other packages
// and the configuration's removeAdditional would strip them.
export const AUTHZ_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authz.configuration.schema.json',
  $configurationModule: 'authz',
  description: 'Authorization configuration (authz.*)',
  type: 'object',
  properties: {
    permissions,
    models: stringList,
    combine: combine(true),
    decisionLog,
    domains: {
      type: 'object',
      propertyNames: { pattern: DOMAIN_NAME_PATTERN, not: { const: ROOT_DOMAIN } },
      additionalProperties: {
        type: 'object',
        properties: {
          parent: { type: 'string', pattern: DOMAIN_NAME_PATTERN },
          combine: combine(false),
          disable: stringList,
          models: stringList,
          permissions,
          engine: engine(false),
          fields: fields(false),
          cache: cache(false),
          audit: audit(false),
          principals: { type: 'object', properties: { companions } },
        },
      },
    },
    principals: {
      type: 'object',
      default: {},
      properties: {
        anonymous: { type: 'object', default: {}, properties: { enabled: { type: 'boolean', default: D.principals.anonymous.enabled } } },
        // Only the root has a default: a domain's unset companions inherits its parent's.
        companions: { ...companions, default: D.principals.companions },
        roleSwitch: {
          type: 'object',
          properties: {
            // null counts as unset: every role then asks for the password.
            requirePassword: { anyOf: [{ type: 'array', items: ROLE_NAME }, { type: 'null' }] },
            // Read by users' OrderedActiveRoleHook; unset and null leave a new session with every held role.
            initial: {
              anyOf: [{ type: 'object', required: ['order'], properties: { order: { type: 'array', minItems: 1, uniqueItems: true, items: ROLE_NAME } } }, { type: 'null' }],
            },
          },
        },
      },
    },
    // Read by users, which has no AUTHZ_DEFAULTS entry, so the defaults are here.
    impersonation: {
      type: 'object',
      default: {},
      properties: {
        permission: { type: 'string', minLength: 1, default: 'user:impersonate' },
        protectedRoles: { type: 'array', items: ROLE_NAME, default: ['admin'] },
      },
    },
    scopes,
    fields: fields(true),
    engine: engine(true),
    cache: cache(true),
    audit: audit(true),
    bus: { type: 'object', properties: { service: { type: 'string', minLength: 1 } } },
    admin,
    hooks: {
      type: 'object',
      default: {},
      propertyNames: { enum: ['check'] },
      properties: {
        // Off by default: with it on, every check pays one Hooks lookup.
        check: { type: 'boolean', default: AUTHZ_DEFAULTS.hooks.check },
      },
    },
  },
};

registerConfigurationSchemaAtImport(AUTHZ_CONFIGURATION_SCHEMA);
