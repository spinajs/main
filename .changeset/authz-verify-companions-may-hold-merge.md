---
"@spinajs/authz-verify": patch
---

The exact engine again declines to prove `separated` when either permission may read a relation marked `companionsHold` at any depth: a principal whose companion holds the other relation can have both permissions, so the bounded engine decides. The merge of #2112 dropped this check, so a separation that a service with a user companion breaks was reported as `holds`.
