# http-socket-client recipes

Task-focused guides for the client of a `@spinajs/http-socket` server: staying connected, writes that are never lost, and typed calls.

| Recipe | Use it when |
| --- | --- |
| [Connect with a token and recover from stops](01-connect-with-a-token-and-recover-from-stops.md) | The server needs a token that expires, and the app must show the connection and recover after a stop. |
| [Queue writes that survive drops and reloads](02-queue-writes-that-survive-drops-and-reloads.md) | No write may be lost or applied twice, whatever the network or a reload does. |
| [Type commands, streams and events with a shared contract](03-type-commands-streams-and-events-with-a-shared-contract.md) | The server and the client should agree on names and payloads at compile time. |
