# fs-onedrive recipes

Tasks specific to the OneDrive / SharePoint provider: connecting a drive with an app registration, and implementing write operations in a subclass. `fsOneDrive` itself reads files; the operations that change the drive reject with `MethodNotImplemented` until a subclass implements them. For named providers, temp files, middlewares and the rest of the `fs` contract, see the [`@spinajs/fs` recipes](../../fs/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect a OneDrive or SharePoint drive and check it at boot](01-connect-a-drive.md) | Your app keeps files in a SharePoint library or a user's OneDrive, and a wrong secret or permission should stop the boot |
| [Implement large-file uploads in a OneDrive subclass](02-large-files-without-writestream.md) | You need `upload()` for files too large for memory, and code would pipe into `writeStream()` on other providers |
