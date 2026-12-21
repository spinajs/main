---
"@spinajs/authn": patch
"@spinajs/authn-local": patch
"@spinajs/authn-testing": patch
"@spinajs/users": patch
---

The verified mark belongs to one address. `IdentityAddressVerifier.markVerified(id, at, address?)` has a new optional argument: the address the identity had before the secret was redeemed. An implementation must write the mark only while the identity still has that address. Existing implementations still compile, but do not close the gap until they compare it. `UserAddressVerifier` does, and so does the mark an invite redeem sets (`PasswordResetOutput.address`, new, optional). Before, a verify link or an invite redeemed while the address was being changed marked the new address, which nobody had proved. `redeemVerification()` answers `invalid` for an identity without an address (audit reason `no_address`).
