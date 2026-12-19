import { writeFile } from 'node:fs/promises';
import { Argument, Command, Option } from '@spinajs/cli';
import { Orm } from '@spinajs/orm';

import { PersonalDataRegistry } from '../../registry.js';
import { privacy } from '../../service.js';
import { PrivacyCliCommand } from '../output.js';

@Command({
  nameAndArgs: 'privacy:export',
  description: 'Exports every row of a data subject as JSON (GDPR Art. 15 and 20); reads past the authorization filters, so run it only for a verified request. A tenant-model subject needs --tenant <id>, a global subject with rows in tenant models --all-tenants <reason>',
  dependencies: [Orm, PersonalDataRegistry],
})
@Argument('subjectType', true, 'the type of the data subject, e.g. users')
@Argument('id', true, 'the primary key of the subject row')
@Option('-o, --out <file>', false, 'write the export to this new file, readable by its owner only; default: print it')
@Option('--force', false, 'overwrite the --out file when it exists')
export class PrivacyExportCommand extends PrivacyCliCommand {
  public async execute(subjectType: string, id: string, options: { out?: string; force?: boolean }): Promise<void> {
    try {
      const found = await privacy().export({ type: subjectType, id });
      const text = JSON.stringify(found, null, 2);
      if (options.out === undefined) {
        this.out(text);
        return;
      }
      try {
        await writeFile(options.out, `${text}\n`, { flag: options.force === true ? 'w' : 'wx', mode: 0o600 });
      } catch (e) {
        if (e instanceof Error && 'code' in e && e.code === 'EEXIST') {
          this.fail(`${options.out} exists: pass --force to overwrite it`);
          return;
        }
        throw e;
      }
      this.out(`export of ${found.subject} written to ${options.out}`);
    } catch (e) {
      this.failed(e);
    }
  }
}
