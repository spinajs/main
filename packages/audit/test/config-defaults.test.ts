import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { createRequire } from 'node:module';

import shipped from '../src/config/audit.js';
import { AUDIT_CONFIGURATION_SCHEMA, deferredConfig } from '../src/index.js';

const expect = chai.expect;
const require = createRequire(import.meta.url);

interface Validator {
  validate(schema: unknown, data: unknown): boolean;
}

// The options of the app validator (packages/configuration/src/configuration.ts initValidator) that fill defaults.
function appAjv(): Validator {
  const Ajv = require('ajv') as { default: new (options: Record<string, unknown>) => Validator & { addKeyword(name: string): void } };
  const ajv = new Ajv.default({ logger: false, allErrors: true, removeAdditional: true, useDefaults: true, coerceTypes: true });
  ajv.addKeyword('$configurationModule');
  return ajv;
}

const filled = (value: Record<string, unknown>): Record<string, unknown> => {
  const copy = structuredClone(value);
  expect(appAjv().validate(AUDIT_CONFIGURATION_SCHEMA, copy), 'valid').to.eq(true);
  return copy;
};

describe('audit shipped config', () => {
  it('holds the schema defaults', () => {
    expect(shipped.audit).to.deep.eq(filled({}));
  });

  it('registers the schema at import', () => {
    expect(DI.get(Array.ofType<unknown>('__configurationSchema__'))).to.include(AUDIT_CONFIGURATION_SCHEMA);
  });

  it('passes the schema unchanged', () => {
    expect(filled(shipped.audit)).to.deep.eq(shipped.audit);
  });

  it('is what a container without a Configuration reads', () => {
    expect(deferredConfig()).to.deep.eq({ ...shipped.audit.deferred, blockCeilingMs: 10 * shipped.audit.deferred.timeoutMs });
  });
});
