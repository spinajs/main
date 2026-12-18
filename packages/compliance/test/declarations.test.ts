import 'mocha';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { AuditVerifyReport } from '@spinajs/audit';

import type { TrailIntegrity } from '../src/index.js';

type CopiedReport = Extract<TrailIntegrity, { readonly report: unknown }>['report'];
// collect() checks audit's report against the copy only; these check the copy against audit's report.
export const copyReadsAsAudit: [CopiedReport] extends [AuditVerifyReport] ? true : false = true;
export const noFieldMissing: [Exclude<keyof AuditVerifyReport, keyof CopiedReport>] extends [never] ? true : false = true;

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
    const { importedFiles, typeReferenceDirectives, ambientExternalModules } = ts.preProcessFile(text, true, true);
    for (const { fileName } of importedFiles) {
      if (fileName.startsWith('.')) queue.push(resolve(dirname(file), fileName).replace(/\\/g, '/').replace(/\.js$/, '.d.ts'));
      else packages.add(fileName);
    }
    for (const { fileName } of typeReferenceDirectives) packages.add(fileName);
    for (const name of ambientExternalModules ?? []) packages.add(name);
  }
  return packages;
}

function optionalPeers(): string[] {
  const manifest: { readonly peerDependenciesMeta?: Record<string, { readonly optional?: boolean }> } = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
  return Object.entries(manifest.peerDependenciesMeta ?? {})
    .filter(([, meta]) => meta.optional === true)
    .map(([name]) => name);
}

describe('compliance declarations', function () {
  this.timeout(120000);

  it('the public entry loads no type of an optional peer', () => {
    const peers = optionalPeers();
    expect(peers).to.include('@spinajs/audit');
    const files = emittedDeclarations();
    const entry = [...files.keys()].find((f) => f.endsWith('/lib/index.d.ts'));
    expect(entry, [...files.keys()].join('\n')).to.not.equal(undefined);
    const reached = packagesReachedFrom(entry!, files);
    expect([...reached]).to.include('@spinajs/manifest');
    expect([...reached].filter((p) => peers.some((peer) => p === peer || p.startsWith(`${peer}/`)))).to.deep.equal([]);
  });
});
