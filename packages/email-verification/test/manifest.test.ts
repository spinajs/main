import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { EMAIL_VERIFICATION_CONFIGURATION_SCHEMA } from '../src/schema.js';

interface Fragment {
  schemas: Record<string, unknown>;
}

describe('manifest of @spinajs/email-verification', () => {
  it('holds every setting of the configuration schema', () => {
    const fragment = JSON.parse(readFileSync(new URL('../lib/manifest.fragment.json', import.meta.url), 'utf8')) as Fragment;
    expect(fragment.schemas[EMAIL_VERIFICATION_CONFIGURATION_SCHEMA.$id]).to.deep.eq(EMAIL_VERIFICATION_CONFIGURATION_SCHEMA);
  });
});
