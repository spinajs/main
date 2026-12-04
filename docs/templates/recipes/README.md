# templates recipes

Task-first guides to `@spinajs/templates`: rendering with any engine, templates in file storage, your own engines, changing shipped engines and rendering documents in background jobs.

| Recipe | Use it when |
| --- | --- |
| [Render a template to a string or a file](01-render-a-template.md) | A service needs HTML, a PDF, a CSV or another document from a model |
| [Keep templates in storage and edit them without a restart](02-templates-in-storage.md) | Templates live on a provider (local, S3, FTP) or must change on a running server |
| [Add your own template engine or output format](03-add-an-engine.md) | No engine package covers your format, or a library should render through `Templates` |
| [Change or replace a shipped engine](04-change-a-shipped-engine.md) | Every template needs shared values, an engine needs other behaviour, or a test needs a fake |
| [Render documents in background jobs](05-render-in-background-jobs.md) | A job renders files and needs the user's language, progress and logs free of secrets |
