import { readFile } from 'node:fs/promises';
import { Command, Option } from '@spinajs/cli';
import { Orm } from '@spinajs/orm';

import { PersonalDataRegistry } from '../../registry.js';
import { privacy } from '../../service.js';
import { PrivacyCliCommand, auditLines } from '../output.js';
import { reportOf } from '../report-file.js';

@Command({
  nameAndArgs: 'privacy:forget-audit',
  description: 'Replays an erasure report through the listeners that erase audit and history payloads, after privacy:erase failed on them; run it in the tenant scope the erasure ran in (--tenant <id> / --all-tenants <reason>)',
  dependencies: [Orm, PersonalDataRegistry],
})
@Option('--report <file>', true, 'the JSON report privacy:erase printed on stderr')
export class PrivacyForgetAuditCommand extends PrivacyCliCommand {
  public async execute(options: { report: string }): Promise<void> {
    try {
      const report = reportOf(JSON.parse(await readFile(options.report, 'utf8')));
      if (!report) {
        this.fail(`${options.report} holds no erasure report: save the JSON privacy:erase prints on stderr`);
        return;
      }
      const replayed = await privacy().forgetAudit(report);
      this.out(`replayed the erasure report of ${replayed.subject}`);
      for (const line of auditLines(replayed)) this.out(line);
    } catch (e) {
      this.failed(e);
    }
  }
}
