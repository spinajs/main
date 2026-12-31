import { Autoinject, Injectable, Singleton } from '@spinajs/di';
// Registers InProcessCredentialChangeBus before the class below, so this bus is the last registration and the one resolved.
import { InProcessCredentialChangeBus } from '@spinajs/authn/bus';
import { CredentialChangeBus } from '@spinajs/authn/contracts';
import type { CredentialChange } from '@spinajs/authn/contracts';
import { MessageBus } from '@spinajs/message-bus';

import { credentialBusTags, readCredentialBusTag } from './tags.js';

/** The credential change bus of authn that also tells the other processes, over the message bus. */
@Singleton()
@Injectable(CredentialChangeBus)
export class MessageBusCredentialChangeBus extends InProcessCredentialChangeBus {
  @Autoinject(MessageBus)
  protected Bus: MessageBus;

  private joined = false;

  /** Never rejects: the change is stored, and a refused message must not fail the revocation that published it. */
  public override async publish(change: CredentialChange): Promise<void> {
    // Not left to the message bus: it waits for its members first, and delivers nothing once it ended.
    await super.publish(change);
    try {
      await this.Bus.publish(credentialBusTags(change));
    } catch (error) {
      this.Log.error({ error, kind: change.kind }, 'Publishing a ${kind} change failed; other processes evict it when their cache TTL ends');
    }
  }

  /** `listener` may be called more than once for one change. */
  public override subscribe(listener: (change: CredentialChange) => void): () => void {
    const remove = super.subscribe(listener);
    if (!this.joined) {
      this.joined = true;
      this.Bus.subscribe(
        // Own changes too: delivered again after the commit of a transaction, they drop what was cached in between.
        ({ tags }) => this.receive(tags),
        () => void super.publish({ kind: 'all' }),
      );
    }
    return remove;
  }

  private receive(tags: readonly string[]): void {
    for (const tag of tags) {
      const change = readCredentialBusTag(tag);
      if (change !== undefined) void super.publish(change);
    }
  }
}
