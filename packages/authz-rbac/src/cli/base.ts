import { AuthzConfigError, AuthzService, SYSTEM } from '@spinajs/authz';
import type { AuthzAdmin } from '@spinajs/authz';
import { AuthzCliBase } from '@spinajs/authz/cli';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

/**
 * Resolves AuthzService only when the command runs it, so a failing authz boot becomes a message; tests set `Authz`.
 *
 * A command file imports no module that declares a model: discovery imports every command file on every spinajs run,
 * and migrate-up then checks a table for each registered model. `prepare()` imports them before the command boots anything;
 * a CLI hook runs before it, and an Orm such a hook resolved cannot read them, so `prepare()` refuses that case.
 */
export abstract class AuthzCliCommand extends AuthzCliBase {
  public Authz?: AuthzService;

  /** Registers the RBAC write handlers of AuthzAdmin and the stores by name, with their records: the CLI loads only the command modules. */
  protected async prepare(): Promise<void> {
    const { AdminIdempotencyRecord } = await import('../admin/index.js');
    const { AssignmentRecord, MembershipRecord, RuleRecord, RuleSubjectRecord, LinkRecord, VersionRecord } = await import('../stores/index.js');
    // A CLI hook (`--tenant` with DbTenantRegistry) may have resolved the Orm already; that Orm never reads these records.
    const orm = DI.get(Orm);
    if (!orm) return;
    const records: ReadonlyArray<typeof ModelBase> = [AdminIdempotencyRecord, AssignmentRecord, MembershipRecord, RuleRecord, RuleSubjectRecord, LinkRecord, VersionRecord];
    const unknown = records.filter((r) => !orm.Models.some((m) => m.type === r));
    if (unknown.length > 0) throw new AuthzConfigError(`${unknown.map((r) => r.name).join(', ')}: the Orm was resolved before this command imported them, so it cannot read them; list '@spinajs/authz-rbac' in system.cli.imports`);
  }

  protected async authz(): Promise<AuthzService> {
    if (!this.Authz) {
      this.Authz = await this.Container.resolve<AuthzService>(AuthzService);
    }
    return this.Authz;
  }

  protected async admin(): Promise<AuthzAdmin> {
    return (await this.authz()).admin();
  }

  /** As SYSTEM with reason 'cli'; a bad command line never boots authz. */
  protected async asSystem(run: () => Promise<void>): Promise<void> {
    await (await this.authz()).runAs(SYSTEM, 'cli', run);
  }
}
