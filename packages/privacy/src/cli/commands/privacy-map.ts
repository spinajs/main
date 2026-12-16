import { Command, Option } from '@spinajs/cli';
import { dataMap, dataMapMarkdown, readManifest } from '@spinajs/manifest';

import { PrivacyCliCommand } from '../output.js';

@Command('privacy:map', 'Prints the personal data map of the application manifest: the data subjects, and every personal model with its columns, categories, retention and purpose')
@Option({ flags: '--format <format>', description: 'md or json', defaultValue: 'md', choices: ['md', 'json'] })
@Option('-m, --manifest <path>', false, 'application manifest file written by spinajs build', 'app.manifest.json')
export class PrivacyMapCommand extends PrivacyCliCommand {
  public async execute(options: { format: string; manifest: string }): Promise<void> {
    try {
      const map = dataMap(await readManifest(options.manifest));
      this.out(options.format === 'json' ? JSON.stringify(map, null, 2) : dataMapMarkdown(map));
    } catch (e) {
      this.failed(e);
    }
  }
}
