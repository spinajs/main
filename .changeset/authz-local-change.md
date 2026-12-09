---
"@spinajs/authz": minor
"@spinajs/authz-http": minor
---

`AuthzChange` has an optional `local: true`: a change a bus delivers to its own process only, because that process may have missed changes. It is never published. The webhook sink of `@spinajs/authz-http` posts nothing for such a change; domains and the access push router handle it as any change.
