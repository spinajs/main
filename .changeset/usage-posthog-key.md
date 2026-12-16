---
"@spinajs/usage": patch
---

The usage ping now has its PostHog project key, so apps start sending the anonymous usage event and print the one-time notice. Turn it off with `SPINAJS_USAGE_DISABLED=1`, `DO_NOT_TRACK=1` or `system.usage.enabled: false`.
