import { expect } from 'chai';
import 'mocha';
import { configurationViolations, createTestApp } from '@spinajs/testing';

import shipped from '../src/config/privacy-cli.js';
import { PRIVACY_CONFIGURATION_SCHEMA } from '../src/index.js';

const SCHEMAS = [PRIVACY_CONFIGURATION_SCHEMA];
const violations = (privacy: unknown) => configurationViolations({ schemas: SCHEMAS, config: { privacy } });

describe('privacy configuration', function () {
  this.timeout(20000);

  it('ships the schema defaults as the package config', async () => {
    const app = await createTestApp({ schemas: SCHEMAS, config: {}, scope: 'child', bootstrap: false });
    const defaults = app.config.get('privacy');
    await app.dispose();
    expect(defaults).to.deep.eq(shipped.privacy);
    expect(shipped.privacy).to.deep.eq({ audit: { keep: [], reads: false }, retention: { batch: 500 }, erase: { chunk: 500 } });
  });

  it('takes every documented key', async () => {
    expect(await violations({ audit: { keep: ['security'], reads: true }, retention: { batch: 200 }, erase: { chunk: 100 } })).to.deep.eq([]);
  });

  it('names a misspelt key instead of dropping it', async () => {
    expect(await violations({ audit: { kept: ['security'] } })).to.include('privacy.audit.kept');
    expect(await violations({ erasure: { chunk: 100 } })).to.include('privacy.erasure');
  });

  it('names a batch or chunk below one and a kept trail that is not a name', async () => {
    expect(await violations({ retention: { batch: 0 } })).to.include('privacy.retention.batch');
    expect(await violations({ erase: { chunk: 1.5 } })).to.include('privacy.erase.chunk');
    expect(await violations({ audit: { keep: [''] } })).to.include('privacy.audit.keep.0');
  });
});
