# manifest recipes

Task-first guides to the application manifest: building it and booting from it, choosing a mode per environment, gating pull requests on breaking API changes, shipping a container image or a one-file bundle, and writing checks of your own over it.

| Recipe | Use it when |
| --- | --- |
| [Build a manifest and boot from it](01-build-and-boot-from-a-manifest.md) | You start with the 4.x build step and want the app to read lists instead of scanning directories |
| [Run prefer in development and require in production](02-pick-a-mode-per-environment.md) | Development should survive a missing manifest and production should refuse to start without one |
| [Fail a pull request on a breaking API change](03-fail-a-pull-request-on-breaking-api-changes.md) | Clients you do not deploy call the API, and a contract change should be visible and blocking |
| [Ship a container image that boots from the manifest](04-ship-a-container-image.md) | You deploy an image and want a fast, fail-fast boot without the compiler, and proof of which build runs |
| [Bundle the app into one file](05-bundle-the-app-into-one-file.md) | The target should get a few files and no `node_modules` |
| [Write your own checks over the manifest](06-write-your-own-manifest-checks.md) | A team rule about routes, permissions or API changes should fail CI |
