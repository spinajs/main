import 'mocha';
import { expect } from 'chai';
import { createRequire } from 'node:module';

import shipped from '../src/config/http-swagger.js';
import { HTTP_SWAGGER_CONFIGURATION_SCHEMA } from '../src/index.js';

const require = createRequire(import.meta.url);

type Json = Record<string, any>;

interface IValidator {
  errors?: Array<{ instancePath: string }> | null;
  addKeyword(keyword: string): void;
  validate(schema: object, data: unknown): boolean;
}

type ValidatorClass = new (options: object) => IValidator;

// The app validator's options (packages/configuration/src/configuration.ts initValidator).
function appAjv(): IValidator {
  const Ajv = require('ajv') as { default: ValidatorClass };
  const ajv = new Ajv.default({ logger: false, allErrors: true, removeAdditional: true, useDefaults: true, coerceTypes: true, $data: true });
  ajv.addKeyword('$configurationModule');
  return ajv;
}

const ajv = appAjv();

function check(config: Json): { ok: boolean; paths: string[]; config: Json } {
  const c = JSON.parse(JSON.stringify(config)) as Json;
  const ok = ajv.validate(HTTP_SWAGGER_CONFIGURATION_SCHEMA, c);
  return { ok, paths: (ajv.errors ?? []).map((e) => e.instancePath), config: c };
}

/** The shipped http.swagger without ui.specUrl, which the package config computes. */
function shippedValues(): { swagger: Json; uiValues: Json } {
  const { ui, ...swagger } = shipped.http.swagger;
  const uiValues: Json = { ...ui };
  delete uiValues.specUrl;
  return { swagger, uiValues };
}

describe('http.swagger configuration schema', () => {
  it('fills the values of the shipped config file, the computed ui.specUrl aside', () => {
    const { swagger, uiValues } = shippedValues();

    expect(check({}).config).to.deep.eq({ ...swagger, ui: uiValues });
  });

  it('accepts the shipped values', () => {
    const { swagger, uiValues } = shippedValues();

    expect(check({ ...swagger, ui: uiValues }).paths).to.deep.eq([]);
  });

  for (const [label, config, path] of [
    ['an enabled switch that is no boolean', { enabled: 'maybe' }, '/enabled'],
    ['a UI stylesheet url that is no string', { ui: { cssUrl: {} } }, '/ui/cssUrl'],
    ['a server without url', { servers: [{ description: 'x' }] }, '/servers/0'],
    ['servers that are no list', { servers: {} }, '/servers'],
  ] as Array<[string, Json, string]>) {
    it(`refuses ${label}`, () => {
      expect(check(config).paths).to.include(path);
    });
  }
});

describe('http-swagger shipped paths', () => {
  it('serves the views of the installed package', () => {
    const normalized = (path: string) => path.replace(/\\/g, '/');
    const views = /\/node_modules\/@spinajs\/http-swagger\/lib\/views$/;

    const provider = shipped.fs.providers.find((p) => p.name === '__fs_swagger_views__');
    const mount = shipped.http.Static.find((s) => s.Route === '/docs/static');

    expect(normalized(provider!.basePath)).to.match(views);
    expect(normalized(mount!.Path)).to.match(views);
  });
});
