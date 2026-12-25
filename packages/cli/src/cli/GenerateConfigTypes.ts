import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Manifest } from '@spinajs/manifest';
import { CliCommand, Command, Option } from '../index.js';
import { optionalPeer } from '../optional-peer.js';

interface GenerateConfigTypesOptions {
  manifest: string;
  out: string;
  modules?: string;
}

@Command('generate:config-types', 'Writes ConfigPaths declarations from app.manifest.json')
@Option('-m, --manifest <path>', false, 'application manifest file', 'app.manifest.json')
@Option('-o, --out <path>', false, 'declaration file to write', 'src/spinajs-config.d.ts')
@Option('--modules <list>', false, 'comma separated config modules to include')
export class GenerateConfigTypes extends CliCommand {
  // Optional peer, loaded lazily: the compiler pulls in the TypeScript compiler API.
  protected importCompiler(): Promise<typeof import('@spinajs/compiler')> {
    return import('@spinajs/compiler');
  }

  public async execute(options: GenerateConfigTypesOptions): Promise<void> {
    const { generateConfigTypes } = await optionalPeer('@spinajs/compiler', 'to use generate:config-types', () => this.importCompiler());

    const manifest = JSON.parse(readFileSync(resolve(options.manifest), 'utf8')) as Manifest;
    const modules = options.modules?.split(',').map((m) => m.trim()).filter((m) => m.length > 0);
    const { source, warnings } = await generateConfigTypes(manifest, { modules });
    for (const warning of warnings) console.error(warning);

    const out = resolve(options.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, source);
    console.log(`Wrote ${out}`);
  }
}
