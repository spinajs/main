---
"@spinajs/authn-orm": patch
---

`DbAuthnThrottle` no longer refuses an attempt within the free budget because a parallel one, or one of an instance whose clock is ahead, was counted with a slightly later time. A key without a delay now stores 1970-01-01 as `next_allowed_at`. `last_attempt_at` never moves back while a key counts on, and a delay runs from it. No migration is needed.
