import 'mocha';
import { expect } from 'chai';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The declarations `tsc` emits for src/, by path with forward slashes, without writing them. */
function emittedDeclarations(): Map<string, string> {
  const config = ts.getParsedCommandLineOfConfigFile(join(PKG_ROOT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined });
  if (config === undefined) throw new Error('compliance tsconfig.json could not be read');
  const options: ts.CompilerOptions = { ...config.options, rootDir: join(PKG_ROOT, 'src'), declaration: true, emitDeclarationOnly: true, composite: false, incremental: false, declarationMap: false, noEmit: false };
  const program = ts.createProgram([join(PKG_ROOT, 'src', 'index.ts')], options);
  const out = new Map<string, string>();
  program.emit(undefined, (file, text) => out.set(file.replace(/\\/g, '/'), text), undefined, true);
  return out;
}

/** Every package a consumer's type check loads through the public entry's declarations. */
function packagesReachedFrom(entry: string, files: ReadonlyMap<string, string>): Set<string> {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const text = files.get(file);
    if (text === undefined) throw new Error(`no declarations emitted for ${file}`);
    for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
      if (fileName.startsWith('.')) queue.push(resolve(dirname(file), fileName).replace(/\\/g, '/').replace(/\.js$/, '.d.ts'));
      else packages.add(fileName);
    }
  }
  return packages;
}

describe('compliance declarations', function () {
  this.timeout(120000);

  it('the public entry loads no type of the optional peer @spinajs/audit', () => {
    const files = emittedDeclarations();
    const entry = [...files.keys()].find((f) => f.endsWith('/lib/index.d.ts'));
    expect(entry, [...files.keys()].join('\n')).to.not.equal(undefined);
    const reached = packagesReachedFrom(entry!, files);
    expect([...reached]).to.include('@spinajs/manifest');
    expect([...reached].filter((p) => p === '@spinajs/audit' || p.startsWith('@spinajs/audit/'))).to.deep.equal([]);
  });
});
