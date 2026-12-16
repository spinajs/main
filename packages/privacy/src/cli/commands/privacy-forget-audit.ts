import { readFile } from 'node:fs/promises';
import { Command, Option } from '@spinajs/cli';
import { DI } from '@spinajs/di';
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
      // A console logger writes its warnings to stderr before the report, so the report is the last JSON line.
      const line = (await readFile(options.report, 'utf8'))
        .split(/\r?\n/)
        .reverse()
        .find((l) => l.startsWith('{'));
      const report = line === undefined ? undefined : reportOf(JSON.parse(line));
      if (!report) {
        this.fail(`${options.report} holds no erasure report: save the JSON privacy:erase prints on stderr`);
        return;
      }
      // The subject's connection commits last: when its step committed, the subject's rows are erased. A subject model
      // without personal columns writes no step, so there every written step must have committed.
      const registry = await DI.resolve(PersonalDataRegistry);
      const subject = registry.subjects().find((s) => report.subject.startsWith(`${s.type}:`));
      const id = subject ? report.subject.slice(subject.type.length + 1) : undefined;
      const erased =
        subject && registry.personal(subject.model) === undefined
          ? report.steps.some((s) => s.committed) && report.steps.every((s) => s.committed || s.action === 'shared')
          : report.steps.some((s) => s.model === subject?.id && s.committed && s.keys?.includes(id ?? ''));
      if (report.dryRun || !subject || !erased) {
        this.fail(`${report.subject} was not erased by this report: rerun privacy:erase instead of replaying it`);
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
