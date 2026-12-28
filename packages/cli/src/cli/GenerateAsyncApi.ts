import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { CliCommand, Command, Option } from '../index.js';

interface GenerateAsyncApiOptions {
  manifest: string;
  out: string;
  title?: string;
  docVersion: string;
  serverUrl?: string;
}

@Command('generate:asyncapi', 'Generates an AsyncAPI 3.0 document from an application manifest')
@Option('-m, --manifest <path>', false, 'application manifest file', 'app.manifest.json')
@Option('-o, --out <path>', false, 'output file', 'asyncapi.json')
@Option('--title <title>', false, 'document title, defaults to the application name')
@Option('--doc-version <version>', false, 'document version', '1.0.0')
@Option('--server-url <url>', false, 'server url, e.g. ws://localhost:4557')
export class GenerateAsyncApi extends CliCommand {
  public async execute(options: GenerateAsyncApiOptions): Promise<void> {
    // Loaded lazily: @spinajs/asyncapi is an optional peer, command discovery must not need it.
    const { readManifest } = await import('@spinajs/manifest');
    const { manifestToAsyncApi } = await import('@spinajs/asyncapi').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ERR_MODULE_NOT_FOUND') throw new Error('install @spinajs/asyncapi to use generate:asyncapi', { cause: err });
      throw err;
    });

    const manifest = await readManifest(options.manifest);
    const doc = manifestToAsyncApi(manifest, {
      title: options.title ?? manifest.app.name,
      version: options.docVersion,
      serverUrl: options.serverUrl,
    });

    const out = resolve(options.out);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(doc, null, 2));
    console.log(`AsyncAPI document written to ${out}`);
  }
}
