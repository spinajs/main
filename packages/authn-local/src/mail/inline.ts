import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { errorClassOf } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { TaskTracker } from '@spinajs/util';

import { AuthnMailDispatcher } from './contracts.js';
import type { AuthnMailRequest } from './contracts.js';
import { AuthnMailDelivery } from './delivery.js';

/**
 * Delivers in this process, after the caller has its answer (`authn.local.mail.delivery: 'InlineAuthnMailDispatcher'`). A failed
 * delivery is logged by its error name and never reaches the caller; nothing retries it.
 */
@Injectable(AuthnMailDispatcher)
@PerChildInstance()
export class InlineAuthnMailDispatcher extends AuthnMailDispatcher {
  @Logger('authn-local')
  protected Log: Log;

  @Autoinject(AuthnMailDelivery)
  protected Delivery: AuthnMailDelivery;

  protected readonly Work = new TaskTracker((err) => this.Log.warn({ errorName: errorClassOf(err) }, 'An authn mail was not delivered: ${errorName}'));

  public async dispatch(request: AuthnMailRequest): Promise<void> {
    this.Work.defer(async () => {
      await this.Delivery.deliver(request);
    });
  }

  public drain(): Promise<void> {
    return this.Work.drain();
  }
}
