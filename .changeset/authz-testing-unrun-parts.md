---
"@spinajs/authz-testing": major
---

`runBehaviour()` no longer knows the parts `B06.rules` and `B09.http`: a harness that names one of them now fails with "has no part". Take the name out of its list. No package ran them: the RBAC model refuses a type-level list whose rules read the row, and no harness has both the `http` and the `orm` facet.
