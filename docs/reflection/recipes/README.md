# reflection recipes

Task-first guides to `@spinajs/reflection`: loading plugin classes from configured folders, replaceable discovery sources, testing scans, mixins and reading method signatures from TypeScript source.

| Recipe | Use it when |
| --- | --- |
| [Load plugin classes from a folder named in config](01-load-classes-from-a-folder.md) | A set of classes grows with the app and should be found by dropping files into a folder |
| [Let other modules add discovery sources](02-pluggable-discovery-sources.md) | Plugins come from folders, packages or a database, and a deployment must be able to change where |
| [Test code that scans directories](03-test-a-directory-scan.md) | A test must point a scan at fixture files without config files |
| [Share methods between classes with mixins](04-share-methods-with-mixins.md) | Unrelated classes need the same group of methods without a common base class |
| [Read method signatures from a TypeScript file](05-read-method-signatures.md) | A build check or generator needs parameter names and declared return types |
