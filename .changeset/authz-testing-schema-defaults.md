---
"@spinajs/authz-testing": patch
---

`TestConfiguration` reads a key it does not hold as the default that a registered configuration schema declares for it, as the real configuration does after validation. An unset section or object reads with the defaults of its keys.
