import 'mocha';
import { expect } from 'chai';
import { restore, stub } from 'sinon';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenerateConfigTypes } from '../src/cli/GenerateConfigTypes.js';

const manifest = fileURLToPath(new URL('../../compiler/test/fixtures/app-basic/app.manifest.json', import.meta.url));

describe('generate:config-types', () => {
  let dir: string;
  let logged: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spinajs-config-types-'));
    logged = [];
    stub(console, 'log').callsFake((m: string) => void logged.push(m));
    stub(console, 'error').callsFake((m: string) => void logged.push(m));
  });
  afterEach(() => {
    restore();
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the ConfigPaths declaration for the requested modules', async function () {
    this.timeout(20000);
    const out = join(dir, 'nested', 'spinajs-config.d.ts');
    await new GenerateConfigTypes().execute({ manifest, out, modules: 'app' });

    const source = readFileSync(out, 'utf8');
    expect(source).to.include('interface ConfigPaths');
    expect(source).to.include(`'app.name': string;`);
    expect(logged.at(-1)).to.include(out);
  });

  it('prints a warning for a requested module the manifest lacks', async function () {
    this.timeout(20000);
    await new GenerateConfigTypes().execute({ manifest, out: join(dir, 'out.d.ts'), modules: 'app,nope' });
    expect(logged.some((l) => l.includes(`'nope'`))).to.equal(true);
  });

  it('refuses a manifest of another version and writes nothing', async () => {
    const old = join(dir, 'old.manifest.json');
    const out = join(dir, 'out.d.ts');
    writeFileSync(old, JSON.stringify({ ...(JSON.parse(readFileSync(manifest, 'utf8')) as object), manifestVersion: 0 }));

    const error = await new GenerateConfigTypes().execute({ manifest: old, out }).then(
      () => undefined,
      (e: Error) => e,
    );

    expect(error?.message).to.include('unsupported manifestVersion 0');
    expect(existsSync(out)).to.equal(false);
  });

  async function failure(nodeMessage: string): Promise<string> {
    class Missing extends GenerateConfigTypes {
      protected override importCompiler(): never {
        throw Object.assign(new Error(nodeMessage), { code: 'ERR_MODULE_NOT_FOUND' });
      }
    }
    try {
      await new Missing().execute({ manifest, out: join(dir, 'out.d.ts') });
    } catch (e) {
      return (e as Error).message;
    }
    return '';
  }

  it('explains how to install the compiler when it is missing', async () => {
    expect(await failure("Cannot find package '@spinajs/compiler' imported from cli")).to.equal('install @spinajs/compiler to use generate:config-types');
  });

  it('names the missing package when a dependency of the compiler is missing', async () => {
    const message = "Cannot find package 'typescript' imported from /app/node_modules/@spinajs/compiler/lib/index.js";
    expect(await failure(message)).to.equal(message);
  });
});
