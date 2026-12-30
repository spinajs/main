---
"@spinajs/message-bus": minor
---

An application with two or more transports that leave the process, and no `messageBus.transport`, does not start: the error names the transports. This also applies to an application that imports both packages and never publishes. Set `messageBus.transport` to one of them. A name that is not registered stops the start as well, so import the transport in the entry file of the application. The `spinajs` bin does not run that file: list a module that imports the transport in `system.cli.imports` too, or every command stops. Before, the first use of the bus failed, and a service that listens in the background only logged it.

The bus is created together with the configuration, so it ends after the servers of the application. A request that is finished during the shutdown can still publish.

`MessageBus.dispose()` logs the error of a transport that fails when the bus stops listening, and no longer rejects.
