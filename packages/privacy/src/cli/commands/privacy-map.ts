import { writeFile } from 'node:fs/promises';
import { Command, Option } from '@spinajs/cli';
import { dataMap, dataMapMarkdown, readManifest } from '@spinajs/manifest';

import { PrivacyCliCommand } from '../output.js';

@Command('privacy:map', 'Prints the personal data map of the application manifest: the data subjects, and every personal model with its columns, categories, retention and purpose')
@Option({ flags: '--format <format>', description: 'md or json', defaultValue: 'md', choices: ['md', 'json'] })
@Option('-m, --manifest <path>', false, 'application manifest file written by spinajs build', 'app.manifest.json')
@Option('-o, --out <file>', false, 'write the map to this file; default: print it')
export class PrivacyMapCommand extends PrivacyCliCommand {
  public async execute(options: { format: string; manifest: string; out?: string }): Promise<void> {
    try {
      const map = dataMap(await readManifest(options.manifest));
      const text = options.format === 'json' ? JSON.stringify(map, null, 2) : dataMapMarkdown(map);
      if (options.out === undefined) {
        this.out(text);
        return;
      }
      await writeFile(options.out, `${text}\n`);
      this.out(`data map written to ${options.out}`);
    } catch (e) {
      this.failed(e);
    }
  }
}
