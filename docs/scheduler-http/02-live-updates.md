# Live updates

Two routes stream what a run does, as Server-Sent Events: one for a single run, one for all runs of a schedule. The events come from the journal of the scheduler, so any replica can serve them, whichever replica executes the run.

| | `GET /scheduler/runs/:id/events` | `GET /scheduler/schedules/:name/events` |
| --- | --- | --- |
| Holds | One run | Every run of the schedule |
| Starts with | The history of the run | New events only |
| After a reconnect | The events you missed | The events you missed |
| Ends | After the final status | Never, until the client or the server closes |
| Tenants | Works inside a tenant | Refused inside a tenant, and for a schedule with `tenancy: 'each'` |

A refused schedule stream answers 400, or 404 for a schedule the tenant does not see. Follow the runs of a per-tenant schedule one by one, inside the tenant.

## Follow a run in the browser

```ts
const source = new EventSource(`/scheduler/runs/${runId}/events`, { withCredentials: true });
const FINAL = ['succeeded', 'failed', 'dead', 'aborted', 'skipped', 'misfired'];

source.addEventListener('progress', (e) => render(JSON.parse(e.data)));
source.addEventListener('status', (e) => {
  // `retrying` and `emitted` are not final: keep listening
  if (FINAL.includes(JSON.parse(e.data).status)) source.close();
});
```

Close the `EventSource` yourself on the final status. If you do not, the browser connects again to a stream that ends at once. In TypeScript on the server, `isTerminalStatus()` of `@spinajs/scheduler` tells a final status.

## Events

The event names are `status`, `step-start`, `step-end`, `progress`, `message`, `log` and `error`. The data is the event as JSON.

A run stores a limited number of `progress` events. After that limit a running run still sends its latest value, marked `"synthetic": true`. Such an event repeats the last `id`, so a reconnect goes on from the last stored event.

## Reconnecting

The browser sends the header `Last-Event-ID` on its own. Any other client sends the last `id` it saw:

```sh
curl -N -H 'Accept: text/event-stream, application/json;q=0.5' -H 'Last-Event-ID: 12' \
  --cookie "ssid=$SSID" "http://localhost:1337/scheduler/runs/$RUN_ID/events"
```

The `id` counts within the run on a run stream, and across all runs on a schedule stream. Do not use an `id` of one stream for the other. A value that is not a number answers 400.

## Important behaviour

- **Accept JSON too.** A client that accepts only `text/event-stream` gets 406 in place of 401, 403 or 404, because error bodies are JSON. Send the `Accept` header shown above.
- **Heartbeat.** The server sends the comment `: ping` every `scheduler.http.sse.heartbeat` milliseconds, so a proxy does not close an idle stream.
- **No buffering.** The answer carries `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`.
- **Shutdown.** The server closes the open streams when it stops. The browser reconnects, to another replica when there is one.

## From the terminal

With `scheduler.cli.http.baseUrl` set to the address of the application, `spinajs scheduler:run --follow` and `spinajs scheduler:run:show --follow` read this stream. The routes need a caller, so set `scheduler.cli.http.headers` too, for example an `Authorization` header. Without `baseUrl` the commands read the database.

## Related

- [Endpoints](01-endpoints.md)
- [Server-Sent Events](../http/30-server-sent-events.md) in `@spinajs/http`
