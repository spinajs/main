import { Autoinject, Injectable, PerChildInstance, Service } from '@spinajs/di';
import { errorClassOf } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { settleWithin, TaskTracker } from '@spinajs/util';
import type { IdentityRef } from '@spinajs/authn/contracts';

import { AuthnMailDispatcher } from './contracts.js';
import type { AuthnMailPurpose } from './contracts.js';
import { AuthnMailDelivery } from './delivery.js';
import { InlineAuthnMailDispatcher } from './inline.js';

/** How long a shutdown waits for the deferred lookups and the mails on their way. */
const DISPOSE_TIMEOUT_MS = 10_000;

/**
 * Takes the mail requests of the flows to the `AuthnMailDispatcher`, and keeps a shutdown waiting for them and for the lookups
 * before them. A container that registers its own stores or mailer has its own one.
 */
@Injectable()
@PerChildInstance()
export class AuthnMailRequests extends Service {
  @Logger('authn-local')
  protected Log: Log;

  @Autoinject(AuthnMailDelivery)
  protected Delivery: AuthnMailDelivery;

  /** `@spinajs/users` registers one per `authn.local.mail.delivery`; none: inline. */
  @Autoinject(AuthnMailDispatcher, { optional: true })
  protected Dispatcher: AuthnMailDispatcher | undefined;

  @Autoinject(InlineAuthnMailDispatcher)
  protected Inline: InlineAuthnMailDispatcher;

  protected readonly Work = new TaskTracker((err) => this.Log.warn({ errorName: errorClassOf(err) }, 'Deferred authn-local work failed: ${errorName}'));

  /**
   * Runs `work` after the caller has its answer, so the time of the answer tells nothing about the account. The container
   * disposes in reverse order: a class that defers injects what its work uses, `AuthnAudit` above all, before this one.
   */
  public defer(work: () => Promise<void>): void {
    this.Work.defer(work);
  }

  /** Hands the request on without a secret (SR-09). False without a mailer: nothing is dispatched then. */
  public async request(id: IdentityRef, purpose: AuthnMailPurpose, ttlSeconds: number): Promise<boolean> {
    if (!this.Delivery.canSend(id, purpose)) return false;
    // The real clock, not ctx.now: the delivery measures the age of the request against it.
    await this.dispatcher().dispatch({ identity: id, purpose, ttlSeconds, requestedAt: new Date() });
    return true;
  }

  /** Resolves once the deferred lookups are done and every mail requested so far was delivered (inline) or handed to the queue. */
  public async drain(): Promise<void> {
    await this.Work.drain();
    await this.dispatcher().drain();
  }

  public async dispose(): Promise<void> {
    const { status } = await settleWithin(this.drain(), DISPOSE_TIMEOUT_MS);
    if (status !== 'fulfilled') {
      this.Log.warn({ status }, 'The process stopped before its authn mails were sent (${status}); some may be lost');
    }
    await super.dispose();
  }

  protected dispatcher(): AuthnMailDispatcher {
    return this.Dispatcher ?? this.Inline;
  }
}
