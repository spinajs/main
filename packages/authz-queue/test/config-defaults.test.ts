import 'mocha';
import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IContainer } from '@spinajs/di';
import { bootConfiguration } from '@spinajs/authz-testing';

import { AUTHZ_QUEUE_CONFIGURATION_SCHEMA } from '../src/index.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// The configuration has no files, so the value can only come from the schema.
const DOMAIN_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { pathToFileURL } from 'node:url';
await import(pathToFileURL(process.argv[1]).href);
class NoFiles extends FrameworkConfiguration {
  loadSources() { this.Sources = []; }
}
DI.register(NoFiles).as(Configuration);
console.log(JSON.stringify((await DI.resolve(Configuration)).get('authz.queue.domain') ?? null));
`;

describe('authz-queue configuration defaults', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(queue: unknown): Promise<unknown> {
    const { child, configuration } = await bootConfiguration({ authz: { queue } }, [AUTHZ_QUEUE_CONFIGURATION_SCHEMA]);
    children.push(child);
    return configuration.get('authz.queue');
  }

  it('come from the schema', async () => {
    expect(await validated(undefined)).to.deep.equal({ domain: 'root', stampedInitiatorWarning: true, systemTask: 'deny' });
  });

  it('of the domain is there when only the job tracking file is loaded', function () {
    this.timeout(30000);
    const file = join(PKG_ROOT, 'lib', 'job', 'job-resource.js');
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', DOMAIN_AFTER_IMPORT, file], { cwd: PKG_ROOT, encoding: 'utf8' });
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.equal('root');
  });
});
