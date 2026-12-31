---
"@spinajs/queue-http-progress": patch
---

`JobsController.getStatus()` declares its reply: it returns `Ok<IJobStatusResponse>`, so the manifest and the OpenAPI document describe the body of `GET /jobs/v1/:jobId/status`. `finishedAt` of `IJobStatusResponse` is typed `DateTime | null`, because the route sends `null` until the job has ended. TypeScript code that reads `finishedAt` in strict mode has to handle `null`, and a subclass that replaces the reply's `data` with another shape has to return a new `Ok`.
