import 'mocha';
import { expect } from 'chai';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { packageVersionNear } from '../src/package-version.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));

describe('packageVersionNear', () => {
  let sandbox: string;

  beforeEach(() => {
    sandbox = mkdtempSync(join(HERE, '.version-sandbox-'));
  });

  afterEach(() => {
    rmSync(sandbox, { recursive: true, force: true });
  });

  /** A bundle at `<sandbox>/dist/app.mjs`, with `pkg` as the package.json one level up from it. */
  const bundleAt = (pkg?: string): URL => {
    mkdirSync(join(sandbox, 'dist'));
    if (pkg !== undefined) writeFileSync(join(sandbox, 'package.json'), pkg);
    return pathToFileURL(join(sandbox, 'dist', 'app.mjs'));
  };

  it("never names the application's version", () => {
    expect(packageVersionNear(bundleAt(JSON.stringify({ name: 'my-app', version: '9.9.9' })))).to.eq('unknown');
  });

  it('names its own version', () => {
    expect(packageVersionNear(bundleAt(JSON.stringify({ name: '@spinajs/tracing', version: '1.2.3' })))).to.eq('1.2.3');
  });

  it('is unknown without a package.json', () => {
    expect(packageVersionNear(bundleAt())).to.eq('unknown');
  });

  it('is unknown for a package.json that is not JSON', () => {
    expect(packageVersionNear(bundleAt('{ name'))).to.eq('unknown');
  });
});
