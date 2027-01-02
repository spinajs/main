import { errorClassOf } from '@spinajs/exceptions';
import type { Log } from '@spinajs/log-common';
import { TaskTracker } from '@spinajs/util';

import { AuthnMailDispatcher } from './contracts.js';
import type { AuthnMailDelivery, AuthnMailRequest } from './contracts.js';

/**
 * Delivers in this process, after the caller has its answer (`authn.local.mail.delivery: 'inline'`). A failed delivery is
 * logged by its error name and never reaches the caller; nothing retries it.
 */
export class InlineAuthnMailDispatcher extends AuthnMailDispatcher {
  private readonly work: TaskTracker;

  constructor(
    protected readonly Delivery: AuthnMailDelivery,
    log: Pick<Log, 'warn'>,
  ) {
    super();
    this.work = new TaskTracker((err) => log.warn({ errorName: errorClassOf(err) }, 'Deferred authn-local work failed: ${errorName}'));
  }

  public async dispatch(request: AuthnMailRequest): Promise<void> {
    this.work.defer(async () => {
      await this.Delivery(request);
    });
  }

  public drain(): Promise<void> {
    return this.work.drain();
  }
}
