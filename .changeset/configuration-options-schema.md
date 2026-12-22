---
"@spinajs/configuration": minor
---

A class picked by name in the configuration can carry a JSON schema of its options: `@OptionsSchema(schema)`. `@AutoinjectService` checks each entry against the schemas of its class and that class's bases before it creates the instance, applies defaults and coercion to a copy, refuses a bad entry with `InvalidConfiguration` (path, entry, class and key, never the value) and warns about a key no schema declares. `checkOptions(type, options, path?)` runs the same check for code that creates such an instance itself. A class without a schema gets its entry as before.
