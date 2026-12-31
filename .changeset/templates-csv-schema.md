---
"@spinajs/templates-csv": patch
---

`templates.csv` is checked at boot by `CSV_TEMPLATES_CONFIGURATION_SCHEMA`: a json2csv option of the wrong type (`delimiter`, `eol`, `header`, `withBOM`, `includeEmptyRows`, `ndjson`, `transforms`, `formatters`) fails the boot with `InvalidConfiguration`, and an unset section reads as `{}`.
