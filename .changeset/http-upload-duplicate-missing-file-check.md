---
"@spinajs/http": patch
---

The upload arguments (`@File`, `@JsonFile`, `@CsvFile`) lose a second "missing file" check that never ran; behaviour is unchanged.
