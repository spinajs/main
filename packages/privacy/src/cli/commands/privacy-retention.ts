import { Command, Option } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

import { PersonalDataRegistry } from '../../registry.js';
import { RetentionFailed, applyRetention, retainedModels } from '../../retention.js';
import { PersonalDataScope, describedScope, scopeOf } from '../../scope.js';
import { PrivacyCliCommand, coverageLines, retentionLines } from '../output.js';

@Command({
  nameAndArgs: 'privacy:retention',
  description: 'Applies retention now: blanks or deletes the personal data whose retention ran out; without --yes it prints what retention covers and writes nothing. Without a tenant option it covers the models that are not tenant models, as the schedule privacy.retention does; with --tenant <id> the tenant models of that tenant',
  dependencies: [Orm, PersonalDataRegistry],
})
@Option('-y, --yes', false, 'apply retention; without it the command only prints what retention covers')
export class PrivacyRetentionCommand extends PrivacyCliCommand {
  public async execute(options: { yes?: boolean }): Promise<void> {
    const scope = DI.resolve(PersonalDataScope);
    const where = describedScope(scopeOf(scope));
    // Across tenants is a tenant run too, so the service refuses it rather than running the global models.
    const retention = scope.currentTenant() === undefined && !scope.acrossTenants() ? 'global' : 'tenant';
    const registry = await DI.resolve(PersonalDataRegistry);
    const tables = new Map(registry.personalModels().map((s) => [s.id, s.table]));
    try {
      if (options.yes !== true) {
        for (const line of coverageLines(retainedModels(registry, scope, retention), where)) this.out(line);
        this.fail(`nothing was written: rerun with --yes to apply retention ${where}`);
        return;
      }
      for (const line of retentionLines(await applyRetention({ scope: retention }), where, tables)) this.out(line);
    } catch (e) {
      if (e instanceof RetentionFailed) for (const line of retentionLines(e.result, where, tables)) this.out(line);
      this.failed(e);
    }
  }
}
