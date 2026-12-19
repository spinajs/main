import { Argument, Command, Option } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

import { PersonalDataRegistry, dataSubjectKey } from '../../registry.js';
import { privacy } from '../../service.js';
import { PrivacyCliCommand, planLines, reportLines } from '../output.js';

interface EraseCliOptions {
  readonly dryRun?: boolean;
  readonly allowUnreachable?: boolean;
  readonly yes?: boolean;
}

@Command({
  nameAndArgs: 'privacy:erase',
  description: 'Erases a data subject (GDPR Art. 17) along its cascade plan; without --yes it prints the plan and writes nothing. On failure the report goes to stderr as JSON and the exit code is 1. A tenant-model subject needs --tenant <id>, a global subject with rows in tenant models --all-tenants <reason>',
  dependencies: [Orm, PersonalDataRegistry],
})
@Argument('subjectType', true, 'the type of the data subject, e.g. users')
@Argument('id', true, 'the primary key of the subject row')
@Option('--dry-run', false, 'apply the refusals and print the row counts without writing')
@Option('--allow-unreachable', false, "erase although a personal model is reached by no data subject's plan")
@Option('-y, --yes', false, 'erase; without it the command only prints the plan')
export class PrivacyEraseCommand extends PrivacyCliCommand {
  public async execute(subjectType: string, id: string, options: EraseCliOptions): Promise<void> {
    try {
      if (options.yes !== true && options.dryRun !== true) {
        for (const line of planLines(privacy().plan(subjectType))) this.out(line);
        const registry = await DI.resolve(PersonalDataRegistry);
        this.fail(`nothing was erased: rerun with --yes to erase ${dataSubjectKey(registry.subject(subjectType).type, id)}`);
        return;
      }
      const report = await privacy().erase({ type: subjectType, id }, { dryRun: options.dryRun === true, allowUnreachable: options.allowUnreachable === true });
      for (const line of reportLines(report)) this.out(line);
    } catch (e) {
      this.failed(e);
    }
  }
}
