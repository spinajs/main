import { fileURLToPath } from 'node:url';
import { analyzePackage } from '@spinajs/compiler';
import { mergeFragments, readManifest } from '@spinajs/manifest';
import type { Manifest, SocketContractEntry } from '@spinajs/manifest';

export const appBasicManifestPath = fileURLToPath(new URL('../../../compiler/test/fixtures/app-basic/app.manifest.json', import.meta.url));

/** app-basic with its chat controller bound to a contract that also sends `chat.message`: only a contract says what the server sends. */
export async function appBasicManifest(): Promise<Manifest> {
  const manifest = await readManifest(appBasicManifestPath);
  const contract: SocketContractEntry = { id: 'app-basic:chat', commands: {}, events: {}, clientEvents: {}, source: { file: 'src/socket/chat.ts', line: 1, col: 1, package: 'app-basic' } };
  const socketControllers = manifest.socketControllers.map((c) => {
    contract.events[`${c.prefix}.message`] = c.events[0].payload;
    return { ...c, contract: contract.id };
  });
  return { ...manifest, socketControllers, socketContracts: [contract] };
}

const corpusRoot = fileURLToPath(new URL('../fixtures/schema-corpus', import.meta.url));

/** The schema-corpus fixture, analyzed from source: one route per schema shape the generators map. */
export async function corpusManifest(): Promise<Manifest> {
  const fragment = await analyzePackage({ tsconfig: `${corpusRoot}/tsconfig.json`, packageRoot: corpusRoot });
  return mergeFragments(fragment, [], { app: { name: 'schema-corpus', version: '0.1.0', root: '.', outDir: 'lib' }, packages: [], generatedAt: '' });
}
