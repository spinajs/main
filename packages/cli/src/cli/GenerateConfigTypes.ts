import { readManifest } from '@spinajs/manifest';
import { CliCommand, Command, Option } from '../index.js';
import { parseList } from '../generateClientFlags.js';
import { optionalPeer } from '../optional-peer.js';
import { writeOutput } from '../write-output.js';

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

    const modules = options.modules === undefined ? undefined : parseList(options.modules);
    const { source, warnings } = await generateConfigTypes(await readManifest(options.manifest), { modules });
    for (const warning of warnings) console.error(warning);

    console.log(`Wrote ${await writeOutput(options.out, source)}`);
  }
}
