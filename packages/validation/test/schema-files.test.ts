import 'mocha';
import { expect } from 'chai';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { FileSystemSource } from '../src/sources.js';

let root: string;
let schemaDirs: string[];

class SchemaDirsConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      system: { dirs: { schemas: schemaDirs } },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    };
  }
}

async function sourceOf(...dirs: string[]) {
  schemaDirs = dirs.map((dir) => join(root, dir));
  DI.register(SchemaDirsConfiguration).as(Configuration);
  await DI.resolve(Configuration);
  return DI.resolve(FileSystemSource);
}

function write(file: string, content = '{}') {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}

const names = (schemas: { file?: string }[]) => schemas.map((s) => s.file);

describe('FileSystemSource files', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'spinajs-schemas-'));
    DI.clearCache();
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    DI.clearCache();
  });

  it('reads the folder and its subfolders, in the order of the file paths', async () => {
    write('app/b.json');
    write('app/a/z.json');
    write('app/a/deep/c.json');
    write('app/notes.txt');
    write('app/m.mjs', 'export default {}');
    write('app/c.cjs', 'module.exports = {}');

    const source = await sourceOf('app');

    expect(names(await source.Load())).to.deep.equal(['c.cjs', 'm.mjs', 'c.json', 'z.json', 'b.json']);
  });

  it('skips files and folders that start with a dot, but not a schema folder that is inside one', async () => {
    write('.build/schemas/a.json');
    write('.build/schemas/.draft.json');
    write('.build/schemas/.cache/b.json');

    const source = await sourceOf('.build/schemas');

    expect(names(source.LoadJSONSchema())).to.deep.equal(['a.json']);
  });

  it('reads a folder with brackets in its name', async () => {
    write('app [v2]/a.json');
    write('app [v2]/b.mjs', 'export default {}');

    const source = await sourceOf('app [v2]');

    expect(names(await source.Load())).to.deep.equal(['b.mjs', 'a.json']);
  });

  it('skips an entry that does not exist or is a file', async () => {
    write('app/a.json');

    const source = await sourceOf('missing', 'app/a.json', 'app');

    expect(names(await source.Load())).to.deep.equal(['a.json']);
  });
});
