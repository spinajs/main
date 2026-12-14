# http-socket-common recipes

A task-by-task guide to `@spinajs/http-socket-common`: one contract module that types the server, the client and their domain errors.

| Recipe | Use it when |
| --- | --- |
| [Share one typed contract between the server and the client](01-share-a-typed-contract-between-server-and-client.md) | A socket server and its clients must agree on command names, payloads, events and errors, checked at compile time and enforced by the server |
