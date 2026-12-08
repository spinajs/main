# log recipes

Task-first guides to `@spinajs/log`: logging from services, routing per environment, rotating files, request context, noise control, alert sinks with retries and fallback, log assertions in tests, and slow-code detection.

| Recipe | Use it when |
| --- | --- |
| [Add logging to a service](01-add-logging-to-a-service.md) | A service needs a named logger with structured fields and full error chains |
| [Send logs to different places per environment](02-route-logs-per-environment.md) | Development wants a console, production JSON on `stdout`, and errors or audit events need their own sinks |
| [Write log files that rotate and clean up after themselves](03-write-rotating-log-files.md) | Logs live on disk and must rotate, compress and expire without losing lines on shutdown |
| [Add a request id and trace id to every log line](04-add-request-context.md) | You need every line of one request or job, across all loggers |
| [Keep noisy and repeated log lines under control](05-control-noisy-logs.md) | Health checks, repeats or client-triggered lines flood the output, or secrets must be redacted |
| [Send error alerts to a webhook, with retries and a file fallback](06-ship-logs-to-a-service.md) | Errors must reach an external service, and entries must survive its outages |
| [Check log output in tests](07-capture-logs-in-tests.md) | A test must assert on log entries, or one module needs debug logging at run time |
| [Find slow code and log it](08-find-slow-code.md) | You need a warning for slow operations and a per-request timing summary |
