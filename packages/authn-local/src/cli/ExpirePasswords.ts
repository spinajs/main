import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { CliCommand, Command } from '@spinajs/cli';
import { PasswordService } from '@spinajs/authn/contracts';

import { PasswordExpirationJob } from '../expiration.js';
import { LocalPasswordService } from '../service.js';

/** For a scheduler (cron, task scheduler): authn-local runs no timer of its own (D16). */
@Command('authn:password-expire', 'Expires passwords older than authn.local.expiration.maxAgeDays')
export class ExpirePasswords extends CliCommand {
  @Logger('authn-local')
  protected Log: Log;

  @Autoinject(Container)
  protected Container: IContainer;

  public async execute(): Promise<void> {
    // Per call: the CLI boots only this command, so `--help` must not build services that can fail on a bad policy.
    const job = await this.Container.resolve(PasswordExpirationJob);
    const result = await job.run();
    // The bin exits when the command returns, which would cut off a mail of delivery 'inline'.
    const passwords = await this.Container.resolve(PasswordService);
    if (passwords instanceof LocalPasswordService) {
      await passwords.drain();
    }

    if (result.idle === 'disabled') {
      this.Log.info('Password expiry is disabled (authn.local.expiration.enabled)');
    } else if (result.idle === 'no_source') {
      this.Log.warn('No PasswordAgeSource is registered; nothing was expired');
    } else {
      const counts = { expired: result.expired, skipped: result.skipped, failed: result.failed };
      const summary = 'Passwords expired: ${expired}, already expired: ${skipped}, failed: ${failed}';
      if (result.failed > 0) {
        this.Log.error(counts, summary);
        process.exitCode = 1;
      } else {
        this.Log.success(counts, summary);
      }
    }
  }
}
