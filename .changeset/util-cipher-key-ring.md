---
"@spinajs/util": minor
---

Adds `cipherKeyRingFrom(options, configPath)` and `CipherKeyRing` to `@spinajs/util/crypto`: AES-256-GCM encryption for secrets an application has to read back, such as a token of another service. The ring writes under the current key, returns the key id to store next to the text, and still reads rows written under the keys in `previous`.
