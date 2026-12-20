---
"@spinajs/authn-orm": patch
---

Adds `CipherKeyRing` and `keyRingFrom` to `@spinajs/authn-orm/cipher`: the AES-256-GCM cipher over a current key and previous keys, which encrypts under the current key and decrypts by the key id a row stores; errors name the config path, never the key.
