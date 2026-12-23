import * as chai from 'chai';
import 'mocha';
import { createRequire } from 'node:module';
import { CONFIGURATION_SCHEMA } from '@spinajs/configuration';
import type { IConfigurationSchema } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

import shipped from '../src/config/authz-orm.js';
import { AUTHZ_CHANGELOG_CONFIGURATION_SCHEMA, AUTHZ_ORM_CONFIGURATION_SCHEMA, AuthzOrmConfigBootstrapper } from '../src/index.js';
import { AUTHZ_VERIFY_CONFIGURATION_SCHEMA } from '../src/verify/schema.js';

const expect = chai.expect;
const require = createRequire(import.meta.url);

type Json = Record<string, unknown>;

interface Validator {
  addKeyword(keyword: string): void;
  validate(schema: object, data: unknown): boolean;
  errors?: { instancePath: string }[] | null;
}

// The app validator's options (packages/configuration/src/configuration.ts initValidator).
function appAjv(): Validator {
  const { default: Ajv } = require('ajv') as { default: new (options: object) => Validator };
  const ajv = new Ajv({ logger: false, allErrors: true, removeAdditional: true, useDefaults: true, coerceTypes: true, $data: true });
  ajv.addKeyword('$configurationModule');
  return ajv;
}

const ajv = appAjv();
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function check(schema: object, config: Json): { ok: boolean; paths: string[]; config: Json } {
  const c = clone(config);
  const ok = ajv.validate(schema, c);
  return { ok, paths: ok ? [] : (ajv.errors ?? []).map((e) => e.instancePath), config: c };
}

const SECTIONS = [
  ['orm', AUTHZ_ORM_CONFIGURATION_SCHEMA],
  ['changelog', AUTHZ_CHANGELOG_CONFIGURATION_SCHEMA],
  ['verify', AUTHZ_VERIFY_CONFIGURATION_SCHEMA],
] as const;

describe('authz-orm shipped config', () => {
  const authz = (shipped as { authz: Record<string, Json> }).authz;

  it('ships exactly the sections whose schemas authz-orm registers', () => {
    expect(Object.keys(shipped)).to.deep.eq(['authz']);
    expect(Object.keys(authz)).to.deep.eq(SECTIONS.map(([name]) => name));
    for (const [name, schema] of SECTIONS) expect(schema.$configurationModule).to.eq(`authz.${name}`);
  });

  for (const [name, schema] of SECTIONS) {
    it(`keeps authz.${name} equal to its schema defaults`, () => {
      expect(authz[name]).to.deep.eq(check(schema, {}).config);
      expect(check(schema, authz[name]).paths).to.deep.eq([]);
    });
  }

  it('registers the three schemas in the Bootstrapper', () => {
    const registered = (): (IConfigurationSchema & { $id?: string })[] => (DI.RootContainer.Cache.get(CONFIGURATION_SCHEMA.key, false) ?? []) as IConfigurationSchema[];
    new AuthzOrmConfigBootstrapper().bootstrap();
    for (const [, schema] of SECTIONS) expect(registered().map((s) => s.$id)).to.include(schema.$id);
  });
});

describe('authz-orm config bounds', () => {
  it('refuses a null requireHistory instead of reading it as off, and coerces a boolean string', () => {
    expect(check(AUTHZ_ORM_CONFIGURATION_SCHEMA, { requireHistory: null }).paths).to.deep.eq(['/requireHistory']);
    expect(check(AUTHZ_ORM_CONFIGURATION_SCHEMA, { requireHistory: 'yes' }).ok).to.eq(false);
    expect(check(AUTHZ_ORM_CONFIGURATION_SCHEMA, { requireHistory: 'true' }).config.requireHistory).to.eq(true);
  });

  it('defaults the rls session off when only bypassRole is set', () => {
    expect(check(AUTHZ_ORM_CONFIGURATION_SCHEMA, { rls: { bypassRole: 'app_system' } }).config.rls).to.deep.eq({ bypassRole: 'app_system', session: false });
  });

  it('refuses an empty domain, access field or bypass role', () => {
    expect(check(AUTHZ_ORM_CONFIGURATION_SCHEMA, { domain: '', accessField: '', rls: { bypassRole: '' } }).paths).to.have.members(['/domain', '/accessField', '/rls/bypassRole']);
  });

  it('refuses a retention below one day and an unknown policy version mode', () => {
    expect(check(AUTHZ_CHANGELOG_CONFIGURATION_SCHEMA, { retentionDays: 0, policyVersion: 'all' }).paths).to.have.members(['/retentionDays', '/policyVersion']);
  });
});
