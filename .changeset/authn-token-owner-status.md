---
'@spinajs/authn': minor
'@spinajs/authn-token': major
---

`DbTokenService` asks `IdentityStatusCheck` whether the owner of a token may act, in place of its own list of flags. The answers are the same. A subclass that reads `this.Identities` uses `Status` of `TokenValidator`.

`IdentityStatusCheck.ownerRefusal(owner)` is new: it asks the `IdentityStore` about an owner of every type, also `service` and `agent`, which `refusal()` lets through.
