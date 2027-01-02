import { Log, Logger } from '@spinajs/log-common';
import { CliCommand, Command } from '@spinajs/cli';
import { Autoinject } from '@spinajs/di';
import { TokenService } from '@spinajs/authn/contracts';

/** Housekeeping for a scheduler (cron, worker); expired and revoked tokens are already refused on use. */
@Command('authn:token-delete-expired', 'Deletes expired and revoked API tokens')
export class DeleteExpiredTokens extends CliCommand {
  @Logger('authn-token')
  protected Log: Log;

  @Autoinject(TokenService)
  protected Tokens: TokenService;

  public async execute(): Promise<void> {
    try {
      const count = await this.Tokens.deleteExpired(new Date());
      this.Log.success({ count }, 'Deleted ${count} expired or revoked token(s)');
    } catch (e) {
      this.Log.error({ error: e }, 'Error while deleting expired tokens');
      process.exitCode = 1;
    }
  }
}
