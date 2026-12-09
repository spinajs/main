---
"@spinajs/compiler": patch
---

The package builds again: the doctor's ignore-comment filter imports `SourceRef` again, and the flow summaries no longer import `unwrap`, which `query-values` stopped exporting.
