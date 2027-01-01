import { Autoinject } from '@spinajs/di';
import { Argument, CliCommand, Command } from '@spinajs/cli';
import { Log, Logger } from '@spinajs/log-common';
import { InvalidArgument } from '@spinajs/exceptions';
import { CLI_ACTOR, IdentityStore, MfaEnrolmentService, cliContext } from '@spinajs/authn/contracts';
// Registers the default MfaEnrolmentService: a directory scan loads this command without the package index.
import '../service/totp-service.js';

@Command('authn:mfa-reset', 'Removes the MFA enrolment and recovery codes of an account; prints no secret')
@Argument('login', true, 'login or email')
export class MfaReset extends CliCommand {
  @Logger('authn-totp')
  protected Log: Log;

  @Autoinject(IdentityStore, { check: true })
  protected Identities: IdentityStore;

  @Autoinject(MfaEnrolmentService)
  protected Enrolments: MfaEnrolmentService;

  public async execute(login: string): Promise<void> {
    const id = await this.Identities.findByLogin(login);
    if (!id) {
      throw new InvalidArgument(`no account with login ${login}`);
    }
    const { reset } = await this.Enrolments.adminReset(CLI_ACTOR, id, cliContext());
    this.Log.success({ login }, reset ? 'MFA reset for ${login}' : 'No MFA enrolment for ${login}');
  }
}
