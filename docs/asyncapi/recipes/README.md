# asyncapi recipes

Task-first guides to `@spinajs/asyncapi`: generating an AsyncAPI 3.0 document of the socket commands, socket events and queue messages, shaping it through types and decorators, and keeping it in step with the app in CI.

| Recipe | Use it when |
| --- | --- |
| [Publish an AsyncAPI document for your socket and queue API](01-publish-an-asyncapi-document.md) | Client teams or other services need your socket commands and queue messages without reading your source |
| [Describe socket messages through TypeScript types](02-describe-messages-through-types.md) | Schema names, delivery options, permissions or redacted replies in the document need to say the right thing |
| [Keep the AsyncAPI document in step with the app](03-keep-the-document-in-step.md) | A committed document must fail CI when stale, carry an error reply, or be matched to a running server |
