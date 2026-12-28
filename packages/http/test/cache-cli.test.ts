import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Cli } from '@spinajs/cli';
import { publishedFs } from '@spinajs/fs';
import { createTestApp, testManifest, withManifest } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { dir, TestConfiguration } from './common.js';

const CACHE_FS = '__fs_controller_cache__';

describe('http:controllers:cache run by the CLI', function () {
  // the command parses the fixture controllers with typescript
  this.timeout(60000);

  let app: TestApp | undefined;
  let cacheDir: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'spinajs-cli-controller-cache-'));
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it('writes the cache when nothing resolved fsService before the CLI', async () => {
    const cache = cacheDir;
    class CliConfiguration extends TestConfiguration {
      public async load(): Promise<void> {
        await super.load();
        this.set(['system', 'dirs', 'cli'], [dir('./../src/cli')]);
        this.set(['system', 'dirs', 'controllers'], [dir('./controllers2')]);
        this.set(
          ['fs', 'providers'],
          this.get<Array<{ name: string }>>('fs.providers').map((p) => (p.name === CACHE_FS ? { ...p, basePath: cache } : p)),
        );
      }
    }

    app = await createTestApp({
      configuration: CliConfiguration,
      register: (c) => {
        // The controller listing is cached per process and keyed by the manifest: one of its own makes it scan controllers2.
        withManifest(testManifest(), 'off')(c);
        c.register(() => ['node', 'script.js', 'http:controllers:cache']).as('__cli_argv_provider__');
      },
    });
    expect(publishedFs(CACHE_FS)).to.be.undefined;

    await app.resolve(Cli);

    expect(await publishedFs(CACHE_FS)?.list('/')).to.have.lengthOf(2);
  });
});
