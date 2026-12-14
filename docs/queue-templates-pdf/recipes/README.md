# queue-templates-pdf recipes

Task-first guides to `@spinajs/queue-templates-pdf`: rendering PDFs in a supervised worker process, storing them on a file provider and telling users when they are ready.

| Recipe | Use it when |
| --- | --- |
| [Render a PDF in a background job and hand out the file](01-render-a-pdf-in-a-background-job.md) | A request asks for a PDF, a worker renders it into storage, and the app follows the job and opens the file |
| [Tell the user when a PDF is ready or has failed](02-notify-when-a-pdf-is-ready.md) | Users or other services must hear about finished and finally failed renders without polling |

For rendering in a job of your own with `Templates.renderToFile()`, see [Render documents in background jobs](../../templates/recipes/05-render-in-background-jobs.md).
