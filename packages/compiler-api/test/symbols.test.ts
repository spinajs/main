import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docText, readFragment } from '../src/index.js';

describe('docText', () => {
  it('normalises a doc comment to LF text', () => {
    expect(docText(' first\r\nsecond\r ')).to.equal('first\nsecond');
    expect(docText('a\rb')).to.equal('a\nb');
  });
});

describe('readFragment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cx-api-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, content: string): string => {
    const path = join(dir, name);
    writeFileSync(path, content);
    return path;
  };
  const fragment = {
    manifestVersion: 2,
    package: { name: 'dep', version: '1.0.0', entry: 'lib/index.js', outDir: 'lib' },
    services: [], values: [], controllers: [], socketControllers: [], socketContracts: [], configModules: [], configUsages: [],
    models: [], migrations: [], schedules: [], commands: [], queueMessages: [], schemas: {}, diagnostics: [],
  };

  it('returns a fragment that validates', () => {
    expect(readFragment(write('ok.json', JSON.stringify(fragment)))?.package.name).to.equal('dep');
  });

  it('returns undefined for a missing file, bad JSON, another version and an invalid fragment', () => {
    expect(readFragment(join(dir, 'none.json'))).to.equal(undefined);
    expect(readFragment(write('bad.json', '{'))).to.equal(undefined);
    expect(readFragment(write('old.json', JSON.stringify({ ...fragment, manifestVersion: 1 })))).to.equal(undefined);
    expect(readFragment(write('short.json', JSON.stringify({ ...fragment, services: undefined })))).to.equal(undefined);
  });
});
