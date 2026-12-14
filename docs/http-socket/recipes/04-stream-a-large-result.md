# Stream a large result in chunks the client can keep up with

Send an export of many rows as a stream reply: the handler is an async generator, the server pulls the next page only while the client has granted credit, and a cancel or a dropped connection stops the database reads. The client resumes from the last row it applied.

## When to use

- A command answers more data than one reply should carry: an audit log export, a report, a document snapshot.
- The client is slower than the database (a phone, a browser writing to IndexedDB) and must not be flooded.
- A live feed (log tail, price ticks for one caller) runs until the client stops it.

## What you need

- Packages: `@spinajs/http-socket`, `@spinajs/di`; `@spinajs/http-socket-client` on the client.
- A policy for the command, such as `SignedIn` from [Push live updates to the members of a room](01-push-live-updates-to-a-room.md).

## Steps

1. Return an async iterable from a `@Command` handler; an `async *` method is the usual form. Read in pages, pass `@Signal()` to the I/O and stop when it aborts. Put the resume position in the payload.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { BasePolicy } from '@spinajs/http';
import { BaseSocketController, Command, Payload, Signal, SocketController, SocketPolicy } from '@spinajs/http-socket';

// The policy of recipe 01.
declare const SignedIn: new () => BasePolicy;

export interface AuditEntry {
  seq: number;
  at: string;
  actor: string;
  action: string;
}

@Injectable()
export class AuditLog {
  protected entries: AuditEntry[] = Array.from({ length: 25_000 }, (_, i) => ({ seq: i + 1, at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(), actor: `user:${i % 40}`, action: 'invoice.viewed' }));

  public async page(afterSeq: number, limit: number, signal: AbortSignal): Promise<AuditEntry[]> {
    signal.throwIfAborted();
    return this.entries.filter((e) => e.seq > afterSeq).slice(0, limit);
  }
}

@SocketController('audit')
@SocketPolicy(SignedIn)
export class AuditSocket extends BaseSocketController {
  @Autoinject()
  protected Log: AuditLog;

  @Command('export', { schema: { type: 'object', properties: { afterSeq: { type: 'integer', minimum: 0 } }, additionalProperties: false } })
  public async *export(@Payload() req: { afterSeq?: number }, @Signal() signal: AbortSignal): AsyncGenerator<AuditEntry[]> {
    let after = req.afterSeq ?? 0;

    while (!signal.aborted) {
      const page = await this.Log.page(after, 500, signal);
      if (page.length === 0) {
        return;
      }
      yield page;
      after = page[page.length - 1].seq;
    }
  }
}
```

2. Size the windows. `maxCredits` caps the credit a client may grant and the unsent packets on a connection; `maxPerConnection` caps open streams; `stallTimeoutMs` fails a stream that waits that long for credit.

```ts
// src/config/sockets.ts
export default {
  http: {
    socket: {
      streams: { maxCredits: 16, maxPerConnection: 4, stallTimeoutMs: 30_000 },
    },
  },
};
```

3. Read the stream on the client with `for await`. `credits` is how many chunks may be in flight or buffered; the client grants more as you read. On a retryable failure, open the stream again from the last applied row.

```ts sample
import { SocketClient, SocketException } from '@spinajs/http-socket-client';

interface AuditEntry {
  seq: number;
  at: string;
  actor: string;
  action: string;
}

export async function downloadAudit(client: SocketClient, save: (rows: AuditEntry[]) => Promise<void>, maxAttempts = 5): Promise<number> {
  let lastSeq = 0;

  for (let attempt = 1; ; attempt++) {
    try {
      for await (const rows of client.stream<AuditEntry[]>('audit.export', { afterSeq: lastSeq }, { credits: 4, whenOffline: 'wait' })) {
        await save(rows);
        lastSeq = rows[rows.length - 1].seq;
      }
      return lastSeq;
    } catch (error) {
      if (!(error instanceof SocketException) || !error.retryable || attempt >= maxAttempts) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, error.retryAfterMs ?? 500));
    }
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant Client
  participant Dispatcher as SocketDispatcher
  participant Stream as ServerStream
  participant Gen as AuditSocket.export
  Client->>Dispatcher: cmd audit.export, credits 4
  Dispatcher->>Gen: handler returns the generator
  Dispatcher-->>Client: ack, stream true
  loop while credit is left and the transport is not backlogged
    Stream->>Gen: next()
    Gen-->>Stream: 500 rows
    Stream-->>Client: chunk seq n
  end
  Client->>Stream: credit 2
  Gen-->>Stream: done
  Stream-->>Client: end
```

1. The request passes the [command pipeline](../04-command-pipeline.md) like any command; the handler returns the generator without running it.
2. `SocketDispatcher.openStream()` checks it: the request must carry `credits` (`client.stream()` sends them, `client.command()` does not), at most `streams.maxCredits`, and the connection may hold at most `streams.maxPerConnection` open streams.
3. The ack goes first, then `ServerStream.run()` calls `next()` only while it holds credit and engine.io's write buffer holds at most `maxCredits` unsent packets. Each value is one `chunk` frame.
4. The generator returning sends `end`; a throw sends `fail` with the mapped error after the chunks already sent.
5. `break` in the client loop, the client's `signal`, a disconnect, a stall and shutdown abort the handler's `@Signal()`. The generator's own loop must stop on it.

Details: [Stream replies](../06-stream-replies.md) and [client streams](../../http-socket-client/06-streams.md).

## Variations

- **A live tail.** A generator that awaits new items and never returns streams until the client breaks out of its loop. Give the client a longer `timeoutMs`: it bounds each wait for the next chunk.
- **Field-level access.** With `@SocketAccess(..., { fields: 'filter' })` every chunk is filtered to the fields the caller may read ([Authorize socket commands](03-authorize-commands-with-permissions.md)).
- **Binary chunks.** A `Buffer`, `Uint8Array` or `ArrayBuffer` chunk travels as a socket.io attachment, not as JSON.
- **Change every chunk.** A `SocketMiddleware` whose `onAfter` replaces `ctx.result` with a wrapping iterator stamps or counts chunks; write it as a plain iterator that forwards `return()` ([Stream replies](../06-stream-replies.md#wrap-every-chunk-of-a-stream)).
- **Any async iterable.** A database cursor or a Node `Readable` returned from the handler works the same way.

## Pitfalls

- A stream handler cannot be `idempotent` or `ordered`: an `async *` method declared so fails the start. Resume by payload position instead.
- Nothing stops a generator that ignores its signal: it keeps reading, and keeps its `maxPerConnection` slot, until it settles.
- `timeoutMs` on the command bounds the time until the stream reply only, not the whole stream.
- Credit counts chunks, not bytes. Keep chunks small and of similar size, and lower `maxCredits` when they are large.
- A dropped connection ends the stream on both sides; nothing resumes on its own.

## See also

- [Stream replies](../06-stream-replies.md)
- [Limits](../13-limits.md)
- [`@spinajs/http-socket-client` streams](../../http-socket-client/06-streams.md)
- [Make socket writes survive drops and reloads](05-make-writes-survive-drops-and-reloads.md)
