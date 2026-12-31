---
"@spinajs/http": major
---

`@Form({ maxFields: 50 })`, `@CsvFile({ Schema, DeleteFile })` and `@JsonFile({ DeleteFile })` compile with an option literal. Breaking, types only: the literals `@JsonFile({ fs })`, which answered 500, and `@Form({ multiples })` and `@FormField(schema, { multiples })`, which did nothing, no longer compile. A variable typed `IUploadOptions` that holds `fs` still compiles in `@JsonFile()` and still answers 500.

Migration: remove `fs` from the options of `@JsonFile()`, and `multiples` from those of `@Form()` and `@FormField()`. `multiples` of `@File()` is unchanged.
