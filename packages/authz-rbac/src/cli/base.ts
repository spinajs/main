import { AuthzService, SYSTEM } from '@spinajs/authz';
import type { AuthzAdmin } from '@spinajs/authz';
import { AuthzCliBase } from '@spinajs/authz/cli';

/**
 * Resolves AuthzService only when the command runs it, so a failing authz boot becomes a message; tests set `Authz`.
 *
 * A command file imports no module that declares a model: discovery imports every command file on every spinajs run,
 * and migrate-up then checks a table for each registered model. `prepare()` imports them before the command boots anything.
 */
export abstract class AuthzCliCommand extends AuthzCliBase {
  public Authz?: AuthzService;

  /** Registers the RBAC write handlers of AuthzAdmin and the stores by name, with their records: the CLI loads only the command modules. */
  protected async prepare(): Promise<void> {
    await import('../admin/index.js');
    await import('../stores/index.js');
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
