# email-verification-orm recipes

Tasks specific to the SQL store of `@spinajs/email-verification`: selecting it, applying its migration and cleaning expired rows. For checks, verifiers and lists in general, see the [`@spinajs/email-verification` docs](../../email-verification/README.md).

| Recipe | Use it when |
| --- | --- |
| [Keep email verification data in your SQL database](01-keep-verification-data-in-sql.md) | Several processes or the CLI must share the verdict cache and the domain lists, and you already run `@spinajs/orm` |
