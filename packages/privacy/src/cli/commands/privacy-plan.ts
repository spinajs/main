import { Argument, Command, Option } from '@spinajs/cli';
import { readManifest } from '@spinajs/manifest';

import { planFromManifest } from '../../manifest-graph.js';
import { PrivacyCliCommand, planLines } from '../output.js';

@Command('privacy:plan', 'Prints the erasure plan of a data subject type from the application manifest: its steps in erasure order, the outward rows, the keys to nullify, the blocked keys and the personal models no plan reaches')
@Argument('subjectType', true, 'the type of the data subject, e.g. users')
@Option('-m, --manifest <path>', false, 'application manifest file written by spinajs build', 'app.manifest.json')
export class PrivacyPlanCommand extends PrivacyCliCommand {
  public async execute(subjectType: string, options: { manifest: string }): Promise<void> {
    try {
      for (const line of planLines(planFromManifest(await readManifest(options.manifest), subjectType))) this.out(line);
    } catch (e) {
      this.failed(e);
    }
  }
}
