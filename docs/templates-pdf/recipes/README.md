# templates-pdf recipes

Task-first guides to `@spinajs/templates-pdf`: page layout with headers, footers and page numbers, fonts and images, and PDFs sent as HTTP downloads. Rendering through `Templates` in general is in the [templates recipes](../../templates/recipes/README.md); rendering in a worker process is in [`@spinajs/queue-templates-pdf`](../../queue-templates-pdf/README.md).

| Recipe | Use it when |
| --- | --- |
| [Print an A4 invoice with a header, a footer and page numbers](01-print-an-invoice-with-header-footer-and-page-numbers.md) | A document needs a paper size, margins and running headers and footers |
| [Use your own fonts and images in a PDF](02-use-fonts-and-images.md) | The PDF must use a brand font, a logo or photos, also in a container |
| [Send a generated PDF as an HTTP download](03-send-a-pdf-as-a-download.md) | A route renders a PDF per request and the server keeps no file |
