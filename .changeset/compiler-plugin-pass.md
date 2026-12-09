---
"@spinajs/compiler-api": patch
"@spinajs/compiler": patch
---

The compiler has the pass that will run compiler plugins: it joins the lists several plugins write and sorts them by source, completes an object section (`authz`, `tenancy`) key by key in fragment order, lets a plugin add fields to another plugin's entries (`amend`) and remove reader-only fields before the fragment is written (`publish`), and applies the package's declared dirs to what plugins wrote. `analyzePackage` does not use it yet.
