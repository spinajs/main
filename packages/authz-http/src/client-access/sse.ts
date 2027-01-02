import { Injectable, Singleton } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { AUTHZ_CHANGED_EVENT, AccessPushTransport, principalKey } from '@spinajs/authz';
import type { AccessChangedEvent, Principal, PrincipalRef } from '@spinajs/authz';
import type { SseStream } from '@spinajs/http';

/** One open stream: `owner` is the principal's own key, which the cap and session ends go by. */
interface EventStream {
  readonly stream: SseStream;
  readonly keys: readonly string[];
  readonly owner: string;
  /** AuthnFacts.sessionHandle of the principal, when a session signed it in. */
  readonly session?: string;
}

/** The principal keys a stream hears: the principal's and those of the identities that speak with it. */
export function pushKeys(principal: Principal): string[] {
  return [...new Set([principal, ...(principal.companions ?? [])].map((p) => principalKey(p)))];
}

/** Server-sent `authz.changed` events for clients without the socket (design §10.4). */
@Singleton()
@Injectable(AccessPushTransport)
export class SseAccessPushTransport extends AccessPushTransport {
  public readonly name = 'sse';

  @Config('authz.http.events.maxStreamsPerPrincipal')
  protected MaxStreamsPerPrincipal: number;

  protected readonly streams = new Map<string, Set<SseStream>>();

  /** By owner key, oldest first. */
  protected readonly owned = new Map<string, EventStream[]>();

  /** Sends the changes of `principal` to an open stream, and closes the principal's oldest streams above the cap. */
  public add(stream: SseStream, principal: Principal): void {
    const owner = principalKey(principal);
    const open = this.owned.get(owner) ?? [];
    for (const oldest of open.slice(0, Math.max(0, open.length - this.MaxStreamsPerPrincipal + 1))) oldest.stream.close();

    const session = principal.authn?.sessionHandle;
    const entry: EventStream = { stream, keys: pushKeys(principal), owner, ...(session ? { session } : {}) };

    for (const key of entry.keys) {
      let set = this.streams.get(key);
      if (!set) this.streams.set(key, (set = new Set()));
      set.add(stream);
    }
    this.owned.set(owner, [...(this.owned.get(owner) ?? []), entry]);

    // Last: for a client that is already gone it runs at once, and must find the entry.
    stream.onClose(() => this.forget(entry));
  }

  public async push(principals: readonly string[] | '*', event: AccessChangedEvent): Promise<void> {
    for (const stream of this.targets(principals)) stream.send({ event: AUTHZ_CHANGED_EVENT, data: event });
  }

  /** Open streams of one principal key, or all of them. */
  public count(principal?: string): number {
    return principal === undefined ? this.targets('*').size : this.streams.get(principal)?.size ?? 0;
  }

  /** Session handles of the open streams of `identity` that a session signed in. */
  public sessionHandles(identity: PrincipalRef): string[] {
    return this.sessionStreams(identity).map((s) => s.session!);
  }

  /** Ends the streams of `identity` that `session` signed in. */
  public endSession(identity: PrincipalRef, session: string): void {
    for (const s of this.sessionStreams(identity)) if (s.session === session) s.stream.close();
  }

  /** Ends the session streams of `identity` whose handle `live` does not list. */
  public endSessionsExcept(identity: PrincipalRef, live: ReadonlySet<string>): void {
    for (const s of this.sessionStreams(identity)) if (!live.has(s.session!)) s.stream.close();
  }

  protected sessionStreams(identity: PrincipalRef): EventStream[] {
    return (this.owned.get(principalKey(identity)) ?? []).filter((s) => s.session !== undefined);
  }

  protected forget(entry: EventStream): void {
    for (const key of entry.keys) {
      const set = this.streams.get(key);
      set?.delete(entry.stream);
      if (set?.size === 0) this.streams.delete(key);
    }
    const rest = (this.owned.get(entry.owner) ?? []).filter((s) => s !== entry);
    if (rest.length === 0) this.owned.delete(entry.owner);
    else this.owned.set(entry.owner, rest);
  }

  protected targets(principals: readonly string[] | '*'): Set<SseStream> {
    const sets = principals === '*' ? [...this.streams.values()] : principals.map((k) => this.streams.get(k) ?? new Set<SseStream>());
    return new Set(sets.flatMap((s) => [...s]));
  }
}
