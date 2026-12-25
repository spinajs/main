---
"@spinajs/http": major
---

Breaking: `ManifestControllerSource` is removed; `FilesystemControllerSource` reads the manifest in every mode. In `prefer` mode the routes now register in the same order as without a manifest; before, they came in the manifest's order. In `require` mode an app that registers its own controller under the class name of a listed one no longer starts, as in the other modes; before, the listed controller was left out without a message.

Migration: delete `DI.unregister(ManifestControllerSource)`. An app that unregisters `FilesystemControllerSource` gets no controllers from the manifest either; register the ones it needs with `DI.register(X).as(BaseController)`. When two controllers share a class name, rename one, or register yours with `DI.register(Mine).as(Theirs)` to replace the listed one.
