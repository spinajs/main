import { AUTHZ_CONFIGURATION_SCHEMA, PermissionRegistryImpl } from '@spinajs/authz';
import Ajv from 'ajv';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileGrants, compileRoles } from '@spinajs/authz-rbac';
import type { GrantDef, RoleDef } from '@spinajs/authz-rbac';
import { expect } from 'chai';
import * as fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import _ from 'lodash';

import { mergeConfig } from '@spinajs/configuration';

import { Findings, convertKeys, convertLayers, loadLayers, readDbFacts, scanSources } from '../src/index.js';
import type { ConvertOptions, ConvertResult } from '../src/index.js';

// UPDATE_GOLDEN=1 rewrites the expected files; review the diff before committing it.
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const ROOT = 'test/fixtures/golden';
const PACKAGES = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Case {
  readonly name: string;
  readonly options: () => Omit<ConvertOptions, 'dirs'>;
}

const CASES: readonly Case[] = [
  // @spinajs/rbac and @spinajs/rbac-http-user 2.0.546 defaults (rbac/src/config/rbac.ts, rbac-http-user/src/config/rbac-http.ts)
  { name: 'default-2.0.546', options: () => ({}) },
  // the shapes of a production app's config, with the DB rows and model sources the converter can read
  { name: 'acme-backend', options: () => ({ db: readDbFacts(`${ROOT}/acme-backend/db.json`), src: scanSources(`${ROOT}/acme-backend/src`) }) },
];

// Read from the built authn packages by path: authz* packages may not depend on authn* (plan §1 rule 10).
const built = async (pkg: string, file: string, name: string) => ((await import(pathToFileURL(join(PACKAGES, pkg, 'lib', file)).href)) as Record<string, { $configurationModule: string; properties: object }>)[name];
// ajv is CommonJS; under ESM its class may sit on .default.
const AjvClass = ((Ajv as unknown as { default?: unknown }).default ?? Ajv) as new (options: object) => { compile(schema: object): ((data: unknown) => boolean) & { errors?: unknown }; errorsText(errors?: unknown): string };

const unix = (s: string) => s.replace(/\r\n/g, '\n');
const read = (text: string): any => new Function(`return ${text.replace(/^\/\/.*$/gm, '').replace('export default', '').trim().replace(/;$/, '')};`)();

describe('golden conversions', () => {
  const env = { NODE_ENV: process.env.NODE_ENV, ACME: process.env.ACME_TWO_FACTOR_AUTH };
  const results = new Map<string, ConvertResult>();

  before(async () => {
    // Config files compute values from these at load time.
    process.env.NODE_ENV = 'test';
    delete process.env.ACME_TWO_FACTOR_AUTH;
    for (const c of CASES) {
      const dir = `${ROOT}/${c.name}/config`;
      results.set(c.name, convertLayers(await loadLayers([dir]), { dirs: [dir], ...c.options() }));
    }
  });

  after(() => {
    if (env.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env.NODE_ENV;
    if (env.ACME !== undefined) process.env.ACME_TWO_FACTOR_AUTH = env.ACME;
  });

  for (const c of CASES) {
    describe(c.name, () => {
      const expectedDir = join(ROOT, c.name, 'expected');

      it('writes the expected files', () => {
        const r = results.get(c.name)!;
        if (UPDATE) {
          fs.rmSync(expectedDir, { recursive: true, force: true });
          fs.mkdirSync(expectedDir, { recursive: true });
          for (const f of r.files) fs.writeFileSync(join(expectedDir, f.name), f.content);
        }
        expect(r.files.map((f) => f.name).sort()).to.deep.equal(fs.readdirSync(expectedDir).sort());
        for (const f of r.files) expect(unix(f.content), f.name).to.equal(unix(fs.readFileSync(join(expectedDir, f.name), 'utf-8')));
      });

      it('writes roles and permissions the 3.0 RBAC compiler accepts', () => {
        const r = results.get(c.name)!;
        const authz = read(r.files.find((f) => f.name === 'authz-generated.ts')!.content).authz;
        const registry = new PermissionRegistryImpl();
        registry.register(
          Object.entries(authz.permissions as Record<string, { fields?: boolean }>).map(([name, d]) => ({ name, ...d })),
          'converted',
        );
        registry.freeze();
        const roles: RoleDef[] = Object.entries(authz.rbac.roles as Record<string, any>).map(([name, d]) => ({
          name,
          extends: d.extends ?? [],
          grants: (d.grants as (string | GrantDef)[]).map((g) => (typeof g === 'string' ? { permission: g } : g)),
          assignable: d.assignable ?? true,
          source: 'converted',
        }));
        const defined = new Set(roles.map((x) => x.name));
        // Roles a 3.0 package fragment defines (admin.users, …) stand in empty.
        for (const name of new Set(roles.flatMap((x) => x.extends))) if (!defined.has(name)) roles.push({ name, extends: [], grants: [], assignable: true, source: 'package' });
        const index = compileGrants(compileRoles(roles), registry);
        expect(index.unmatchedGlobs).to.deep.equal([]);
        expect(index.droppedFields).to.deep.equal([]);
      });

      it('writes authz and authn config the 3.0 schemas accept', async () => {
        // The authn schema and the fragments the authn packages register for their subtrees.
        const authnSchemas = [
          await built('authn', 'schemas/authn.configuration.js', 'AUTHN_CONFIGURATION_SCHEMA'),
          await built('authn-session', 'schema.js', 'AUTHN_SESSION_CONFIGURATION_SCHEMA'),
          await built('authn-local', 'schema.js', 'AUTHN_LOCAL_CONFIGURATION_SCHEMA'),
          await built('authn-token', 'schema.js', 'AUTHN_TOKEN_CONFIGURATION_SCHEMA'),
          await built('authn-token', 'schema.js', 'AUTHN_JWT_CONFIGURATION_SCHEMA'),
          await built('authn-keys', 'schema.js', 'AUTHN_KEYS_CONFIGURATION_SCHEMA'),
          await built('authn-totp', 'schema.js', 'AUTHN_TOTP_CONFIGURATION_SCHEMA'),
          await built('authn-http', 'schema.js', 'AUTHN_HTTP_CONFIGURATION_SCHEMA'),
        ];
        const ajv = new AjvClass({ allErrors: true, strict: false, useDefaults: true, $data: true });
        const validateAuthz = ajv.compile(AUTHZ_CONFIGURATION_SCHEMA);
        const validateAuthn = authnSchemas.map((schema) => ({ module: schema.$configurationModule, validate: ajv.compile(schema) }));
        const r = results.get(c.name)!;
        const handDone = r.findings.some((x) => x.code === 'guard-privileged-permission');
        for (const f of r.files) {
          const root = f.name.split('-')[0] as 'authz' | 'authn';
          if (!f.name.endsWith('.ts') || (root !== 'authz' && root !== 'authn')) continue;
          // An env file is loaded over the common one, so it is validated as the app sees it, merged.
          const common = r.files.find((x) => x.name === `${root}-generated.ts`);
          const value = mergeConfig(common && common !== f ? _.cloneDeep(read(common.content)[root]) : {}, read(f.content)[root], 'replace');
          // The finding leaves privilegedPermission to a person; give it one, as they would.
          if (root === 'authz' && handDone) value.admin.guard.privilegedPermission = 'users:update';
          if (root === 'authz') {
            expect(validateAuthz(value), `${f.name}: ${ajv.errorsText(validateAuthz.errors)}`).to.equal(true);
            continue;
          }
          for (const { module, validate } of validateAuthn) {
            const subtree = module === 'authn' ? value : _.get(value, module.slice('authn.'.length));
            if (subtree !== undefined) expect(validate(subtree), `${f.name} ${module}: ${ajv.errorsText(validate.errors)}`).to.equal(true);
          }
        }
      });
    });
  }

  it('reproduces the 2.x scope of design §18.3 (a) on the anonymised back-office role', () => {
    const authz = read(results.get('acme-backend')!.files.find((f) => f.name === 'authz-generated.ts')!.content).authz;
    const role = authz.rbac.roles['partner.backoffice'];
    expect(role.extends).to.deep.equal(['user', 'route.home', 'route.salesman', 'route.campaigns', 'localisations.read', 'location.subscriptions']);
    expect(role.grants.slice(0, 8)).to.deep.equal(
      ['CampaignView', 'Campaign'].flatMap((res) => ['create', 'read', 'update', 'delete'].map((v) => ({ permission: `${res}:${v}`, relation: 'partner' }))),
    );
    expect(role.grants).to.include('Client:create');
  });
});

describe('two-factor settings', () => {
  it('carries every key of the 3.0 schema and nothing the schema refuses', async () => {
    const schema = await built('authn-totp', 'schema.js', 'AUTHN_TOTP_CONFIGURATION_SCHEMA');
    const valid = { issuer: 'ACME', algorithm: 'SHA256', digits: 8, period: 60, window: 2, recoveryCodes: 5 };
    expect(Object.keys(valid)).to.have.members(Object.keys(schema.properties));
    const ajv = new AjvClass({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    const out = convertKeys({ rbac: { otpauth: { ...valid, perod: 30, secretSize: 32 } } }, {}, new Findings());
    const totp: unknown = _.get(out.authn, ['authn', 'mfa', 'totp']);
    expect(validate(totp), ajv.errorsText(validate.errors)).to.equal(true);
    expect(totp).to.deep.equal(valid);
  });
});

// The output is loaded by the 4.x rule, where an env file replaces an array and 2.x joined it with the common one.
describe('golden env arrays', () => {
  const dir = `${ROOT}/env-arrays/config`;
  const expectedDir = join(ROOT, 'env-arrays', 'expected');
  let r: ConvertResult;
  const file = (name: string) => read(r.files.find((f) => f.name === name)!.content) as object;
  const at = (name: string, path: string): unknown => _.get(file(name), path.split('.')) as unknown;

  before(async () => {
    r = convertLayers(await loadLayers([dir]), { dirs: [dir] });
  });

  it('writes the expected files', () => {
    if (UPDATE) {
      fs.rmSync(expectedDir, { recursive: true, force: true });
      fs.mkdirSync(expectedDir, { recursive: true });
      for (const f of r.files) fs.writeFileSync(join(expectedDir, f.name), f.content);
    }
    expect(r.files.map((f) => f.name).sort()).to.deep.equal(fs.readdirSync(expectedDir).sort());
    for (const f of r.files) expect(unix(f.content), f.name).to.equal(unix(fs.readFileSync(join(expectedDir, f.name), 'utf-8')));
  });

  it('keeps every protected role of the 2.x prod view in the prod file', () => {
    expect(at('authz-generated.ts', 'authz.impersonation.protectedRoles')).to.deep.equal(['system', 'auditor']);
    expect(at('authz-generated.prod.ts', 'authz.impersonation.protectedRoles')).to.deep.equal(['system', 'auditor', 'finance']);
  });

  it('writes the joined list for the generator characters', () => {
    expect(at('authn-generated.prod.ts', 'authn.local.generator.characters')).to.deep.equal(['abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0123456789', '0123', '!?']);
  });

  it('writes the joined list for an array copied through Writer.data() and for a key set on its own', () => {
    expect(at('users-generated.prod.ts', 'users.user.reserved')).to.deep.equal(['root', 'ops']);
    expect(at('authz-generated.prod.ts', 'authz.token.excludedRoles')).to.deep.equal(['agent', 'bot']);
  });

  it('leaves a composed array as a delta, or the loader would list the common entries twice', () => {
    const grants = JSON.stringify(at('authz-generated.prod.ts', 'authz.rbac.roles.editor.grants'));
    expect(grants).to.contain('note:');
    expect(grants).to.not.contain('doc:');
    expect(JSON.stringify(at('authz-generated.ts', 'authz.rbac.roles.editor.grants'))).to.contain('doc:');
  });

  it('gives the loader the value of the 2.x prod view', () => {
    const loaded = mergeConfig(_.cloneDeep(file('authz-generated.ts')), file('authz-generated.prod.ts'), 'replace');
    expect(_.get(loaded, ['authz', 'impersonation', 'protectedRoles'])).to.deep.equal(['system', 'auditor', 'finance']);
  });
});
