# electron recipes

Task-first guides to `@spinajs/electron`: booting SpinaJS in the Electron main process, exposing main-process services to a context-isolated renderer, and keeping app data in a SQLite file in the user data folder.

| Recipe | Use it when |
| --- | --- |
| [Boot SpinaJS in the Electron main process](01-boot-in-the-main-process.md) | You start a desktop app and want SpinaJS config, logging and services in main, reachable from the renderer |
| [Expose a main-process service to the renderer](02-expose-a-service-to-the-renderer.md) | The renderer needs one feature of the main process, and must reach nothing else |
| [Keep app data in a SQLite file in the user data folder](03-sqlite-in-the-user-data-folder.md) | The app stores its data locally and must create and upgrade its own tables |
