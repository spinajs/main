# Server-sent events

An action that returns `SseResponse` keeps the connection open and sends events to the browser as they happen: job progress, notifications, a live feed. The browser reads them with `EventSource`. The response sends heartbeats, notices when the client leaves, and closes when the server stops.

## How it works

1. The policies, middlewares and arguments of the route run first. When one of them refuses the request, the client gets a normal error reply and no stream opens.
2. The action returns `new SseResponse(handler, options?)`. The response sets the cookies and headers from `options`, then its own headers, answers 200 and flushes the headers.
3. It calls `handler(stream, req)` (`SseHandler`) with an `SseStream`. The handler may finish at once and keep the stream for later: the connection stays open until the stream is closed.
4. A comment line `: ping` is sent every `HeartbeatMs`, so proxies do not close a quiet connection.
5. The stream closes when the handler calls `stream.close()`, when the client goes away, or when `HttpServer` starts to stop. Each `onClose` callback runs once.

| Header | Value | Why |
| --- | --- | --- |
| `Content-Type` | `text/event-stream; charset=utf-8` | the event stream format |
| `Cache-Control` | `no-cache, no-transform` | no caching, and the `Compression` middleware leaves the stream alone |
| `Connection` | `keep-alive` | |
| `X-Accel-Buffering` | `no` | nginx sends each event at once |

`options.Headers` cannot change these four, and `options.StatusCode` is ignored: the status is always 200.

## API

`ISseResponseOptions` is [`IResponseOptions`](10-responses.md#response-classes) plus one field:

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `HeartbeatMs` | `number` | `SSE_DEFAULT_HEARTBEAT_MS` (15000) | Milliseconds between two `: ping` comments. `0` sends none. |

`SseStream`:

| Member | Meaning |
| --- | --- |
| `send(event: ISseEvent)` | Sends one event. Does nothing when the stream is closed. |
| `comment(text)` | Sends a comment, one `:` line per line of text. `EventSource` ignores it. |
| `onClose(callback)` | Runs `callback` when the stream closes, or at once when it is closed already. Release timers and subscriptions here. |
| `close(options?)` | Ends the response. `{ dropConnection: true }` also closes the socket. A second call does nothing. |
| `Closed` | `true` after the stream closed. |

`ISseEvent`:

| Field | Type | Meaning |
| --- | --- | --- |
| `data` | anything but `undefined` | A string is sent as it is, one `data:` line per line of text. Any other value is sent as JSON. |
| `event` | `string` | Event name for `addEventListener` in the browser. Without it the browser fires `message`. |
| `id` | `string \| number` | The browser sends the last one back in `Last-Event-ID` when it reconnects. |

A line break in `event` or `id` throws `InvalidArgument`.

`closeAllSseStreams()` closes every open stream of the process and drops the connections. It runs by itself on the `http.server.closing` event, so open streams do not hold up a [shutdown](01-http-server.md#lifecycle). Call it in a test that leaves streams open.

`SseResponse` creates and opens the stream. Create an `SseStream(res, heartbeatMs)` yourself only outside a controller, for example in an Express handler, and call its `open()` before the first `send()`.

## Important behaviour

- An error the handler throws or rejects with cannot become a normal error reply, because the headers are sent. The client gets an event named `stream-error` with `{ "message": ... }` and the stream closes. The message and the log line follow the [error replies](11-error-handling.md): an error that would answer 500 is logged as an error, and in production its message is `Internal server error`; the message of an exception mapped to another status, such as `Forbidden`, is sent as it is. `@OnError` does not see the error.
- An error thrown in a timer or an event listener the handler started is not caught by the response at all.
- The policies run once, when the stream opens. A stream stays open after the user logs out or loses a grant.
- An open stream counts as a request in flight for the [concurrency limit](28-concurrency-limit.md).
- The slow request warning reports a closed stream as a slow request. Put `@SlowThreshold(Infinity)` on the route.

## Best practices

- Release every timer, listener and subscription in `stream.onClose()`.
- Send text that comes from users inside an object, such as `{ data: { text } }`. JSON keeps its line breaks inside one field.
- Give events an `id` and read `Last-Event-ID`, so a client that reconnects misses nothing.
- Close the stream when the work is done, and tell the client first: `EventSource` reconnects after the server closes.

## Patterns and antipatterns

```ts
// Don't: the timer runs forever after the client left, and nothing catches a failing load().
return new SseResponse((stream) => {
  setInterval(async () => stream.send({ data: await this.load() }), 1000);
});

// Do
return new SseResponse((stream) => {
  const timer = setInterval(() => {
    this.load()
      .then((data) => stream.send({ data }))
      .catch((error: unknown) => {
        this._log.error({ error }, 'Loading the feed failed');
        stream.send({ event: 'failed', data: { message: 'the feed is not available' } });
        stream.close();
      });
  }, 1000);
  stream.onClose(() => clearInterval(timer));
});
```

## Examples

### Progress of a job, with reconnect

```ts sample
import { EventEmitter } from 'node:events';
import { BaseController, BasePath, Get, Header, Param, SlowThreshold, SseResponse } from '@spinajs/http';

interface IProgress {
  step: number;
  percent: number;
}

const history = new Map<string, IProgress[]>();
const updates = new EventEmitter();

@BasePath('jobs')
export class JobProgressController extends BaseController {
  /** GET /jobs/import-7/events */
  @Get(':id/events')
  @SlowThreshold(Infinity)
  public events(@Param() id: string, @Header('Last-Event-ID') lastEventId?: string) {
    return new SseResponse(
      (stream) => {
        const push = (progress: IProgress) => {
          stream.send({ id: progress.step, event: 'progress', data: progress });
          if (progress.percent === 100) {
            stream.send({ event: 'done', data: { id } });
            stream.close();
          }
        };

        // What the client missed while it was away.
        const seen = Number(lastEventId ?? 0);
        (history.get(id) ?? []).filter((p) => p.step > seen).forEach(push);

        updates.on(id, push);
        stream.onClose(() => updates.off(id, push));
      },
      { HeartbeatMs: 10_000 },
    );
  }
}
```

```js
// In the browser
const source = new EventSource('/jobs/import-7/events');
source.addEventListener('progress', (e) => render(JSON.parse(e.data)));
source.addEventListener('done', () => source.close());
```

## Related

- [Responses](10-responses.md): the other response classes.
- [HTTP server](01-http-server.md#lifecycle): shutdown and `http.server.closing`.
- [Request deadlines](29-request-deadlines.md) and [Concurrency limit](28-concurrency-limit.md): limits a long-lived reply meets.
