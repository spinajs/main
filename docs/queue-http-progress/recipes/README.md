# queue-http-progress recipes

Task-first guides to `@spinajs/queue-http-progress`: a progress bar fed by the job status route, a server-sent events stream built on it, and support access to every job.

| Recipe | Use it when |
| --- | --- |
| [Show a job's progress in the browser](01-show-job-progress-in-the-browser.md) | A request starts a background job and the page shows its progress and result |
| [Stream a job's progress with server-sent events](02-stream-job-progress-with-server-sent-events.md) | Pages should get each change pushed over one connection instead of polling |
| [Let support staff read every job](03-let-support-staff-read-every-job.md) | Support must open any user's job, jobs without an owner, or a list of failed jobs |

To run the job itself (transport, worker, retries), start with the [queue recipes](../../queue/recipes/README.md).
