# fs-onedrive recipes

Tasks specific to the OneDrive / SharePoint provider: connecting a drive with an app registration, and moving large files in and out of it. `fsOneDrive` reads and writes files; `copy`, `move`, `rename` and `rm` reject with `MethodNotImplemented` until a subclass implements them. For named providers, temp files, middlewares and the rest of the `fs` contract, see the [`@spinajs/fs` recipes](../../fs/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect a OneDrive or SharePoint drive and check it at boot](01-connect-a-drive.md) | Your app keeps files in a SharePoint library or a user's OneDrive, and a wrong secret or permission should stop the boot |
| [Upload large files and stream them back](02-large-files.md) | Files are too large for memory: uploads, request bodies and downloads should be streamed |
