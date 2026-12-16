import 'mocha';
import { expect } from 'chai';
import { rm } from 'fs/promises';
import { join, resolve } from 'path';

import { Cli } from '@spinajs/cli';
import { Log } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { publishedFs } from '../src/index.js';
import { dir, SilentLog, TestConfiguration } from './common.js';

const created = join(dir('./files'), 'cli-run');

class CliConfiguration extends TestConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.set(['system', 'dirs', 'cli'], [resolve(process.cwd(), 'src', 'cli')]);
  }
}

describe('fs commands run by the CLI', function () {
  this.timeout(20000);

  let app: TestApp | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    process.exitCode = undefined;
    await rm(created, { recursive: true, force: true });
  });

  it('a command runs when nothing resolved fsService before the CLI', async () => {
    app = await createTestApp({
      configuration: CliConfiguration,
      register: (c) => {
        c.register(SilentLog).as(Log);
        c.register(() => ['node', 'script.js', 'fs-mkdir', 'test', 'cli-run']).as('__cli_argv_provider__');
      },
    });
    expect(publishedFs('test')).to.be.undefined;

    await app.resolve(Cli);

    expect(await publishedFs('test')?.exists('cli-run')).to.be.true;
  });
});
