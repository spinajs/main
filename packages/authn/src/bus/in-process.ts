import { Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { ListenerSet } from '@spinajs/util';

import { CredentialChangeBus } from '../contracts/credential-bus.js';
import type { CredentialChange } from '../contracts/credential-bus.js';

/** Delivers each change synchronously to the listeners of this process. */
@Injectable(CredentialChangeBus)
export class InProcessCredentialChangeBus extends CredentialChangeBus {
  @Logger('authn')
  protected Log: Log;

  private readonly listeners = new ListenerSet<CredentialChange>((err, change) => this.report(err, change));

  public publish(change: CredentialChange): Promise<void> {
    this.listeners.emit(change);
    return Promise.resolve();
  }

  public subscribe(listener: (change: CredentialChange) => void): () => void {
    return this.listeners.add(listener);
  }

  /** A failing listener must not stop the others, nor the revoke that published. */
  protected report(err: unknown, change: CredentialChange): void {
    try {
      this.Log.error({ error: err, kind: change.kind }, 'A credential change listener failed on a ${kind} change');
    } catch {
      // Built with new, outside a container with a logger.
    }
  }
}
