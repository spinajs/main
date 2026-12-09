# tracing recipes

Task-first guides to `@spinajs/tracing`: spans around your own code, the service name and sampler, span processors, trace context across process boundaries, and span assertions in tests.

| Recipe | Use it when |
| --- | --- |
| [Trace a unit of work with `withSpan`](01-trace-your-own-code.md) | A step of your request or job should show up as its own span in the trace |
| [Configure tracing: service name and sampling](02-configure-tracing.md) | Traces need a real service name, resource attributes or a sampling ratio |
| [Send spans to a backend or the console](03-export-spans.md) | Spans should be printed, exported somewhere new, or stamped with an attribute |
| [Continue a trace across a process boundary](04-propagate-trace-context.md) | Your code calls another service or reads a channel SpinaJS does not trace |
| [Assert spans in tests](05-test-spans.md) | A test must keep span names, nesting, attributes and error status stable |
