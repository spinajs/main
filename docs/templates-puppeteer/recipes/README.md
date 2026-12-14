# templates-puppeteer recipes

Task-first guides to the headless Chromium base of the PDF and image renderers: running it in a container and keeping many renders on one browser. For rendering templates in general, see the [templates recipes](../../templates/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Run the PDF renderer in a Docker container](01-run-in-a-container.md) | Renders work locally but Chromium fails to launch, crashes or keeps the container alive in Docker |
| [Share one Chromium and cap concurrent renders](02-cap-concurrent-renders.md) | A batch or an endpoint starts many renders at once and Chromium runs out of memory |
