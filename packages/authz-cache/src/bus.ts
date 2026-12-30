import { ChangeBus, InProcessChangeBus, changeTagsField, isValidField } from '@spinajs/authz';
import type { AuthzChange } from '@spinajs/authz';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { MessageBus } from '@spinajs/message-bus';
import { changeBusTags, readAuthzChangeTag } from './tags.js';

/**
 * A ChangeBus on the message bus: every process the transport of the message bus reaches hears every change. Select it
 * with `authz.bus.service: 'MessageBusChangeBus'`. Subscribers on this process hear a change once, at once and as made.
 */
@Singleton()
@Injectable(ChangeBus)
export class MessageBusChangeBus extends InProcessChangeBus {
  @Autoinject(MessageBus)
  protected Bus: MessageBus;

  @Logger('authz-cache-bus')
  protected Log: Log;

  private joined: (() => void) | undefined;

  /** Never rejects: the change is stored already, so a message the transport refuses must not fail it. */
  public override async publish(change: AuthzChange): Promise<void> {
    await super.publish(change);
    // A local change re-syncs this process only: the other processes did not miss what this one did.
    if (change.local === true) return;
    try {
      await this.Bus.publish(changeBusTags(change), { from: this });
    } catch (error) {
      this.Log.error({ error }, 'authz change bus: publishing a change failed and is not sent again; other processes keep their decisions until they expire or reload');
    }
  }

  public override subscribe(fn: (c: AuthzChange) => void): () => void {
    const remove = super.subscribe(fn);
    this.joined ??= this.Bus.subscribe(
      ({ tags, from }) => {
        // publish() told the subscribers already, and inside a transaction the message bus delivers it twice.
        if (from !== this) this.receive(tags);
      },
      () => void super.publish(Object.freeze({ tags: Object.freeze(['*']), at: new Date(), local: true })),
    );
    return remove;
  }

  private receive(busTags: readonly string[]): void {
    const read = busTags.map(readAuthzChangeTag).filter((tag) => tag !== undefined);
    for (const [domain, group] of Map.groupBy(read, (tag) => tag.domain)) {
      const tags = group.map(({ tag }) => tag);
      const valid = isValidField(changeTagsField, tags) ? tags : ['*'];
      void super.publish(Object.freeze({ ...(domain === undefined ? {} : { domain }), tags: Object.freeze(valid), at: new Date() }));
    }
  }
}
