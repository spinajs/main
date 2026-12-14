# client recipes

Task-by-task guides to `@spinajs/client`: generating the typed client, authenticating calls, handling problem replies, React hooks and testing without a server.

| Recipe | Use it when |
| --- | --- |
| [Generate a typed client for your API](01-generate-a-typed-client.md) | A frontend or another service calls your API and should get typed methods instead of hand-written `fetch` calls |
| [Authenticate calls with tokens or cookies](02-authenticate-calls.md) | Calls need a bearer token that can expire, a browser session cookie, or the visitor's credentials from a server |
| [Handle API errors and show them on forms](03-handle-api-errors.md) | The caller branches on error codes, or a form should show the server's validation errors per field |
| [Fetch and change data from React](04-fetch-data-in-react.md) | A React app reads and writes the API with React Query or SWR |
| [Test code that calls the API without a server](05-test-without-a-server.md) | Unit tests, component tests or stories need the client without a running API |
