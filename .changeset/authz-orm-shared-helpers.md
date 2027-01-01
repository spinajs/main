---
"@spinajs/authz-orm": patch
---

Uses the shared `truncate`, `idText`, `tryStringify`, `compareStrings`, `isValidDate`, `isObjectLike` and `errorMessage` helpers instead of local copies; no behaviour change, except that a valid Date from another realm is accepted as a decision log range and a non-Error value in an RLS finding is described as `[object Object]`.
