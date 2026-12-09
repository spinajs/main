---
'@spinajs/http': patch
---

With a manifest, a route argument typed `DateTime | undefined` is read by `DateTimeHydrator`. Under `strictNullChecks` TypeScript records that union as `Object`, so an ISO date answered 400 "invalid JSON" and seconds, `true` or an object reached the action raw. The boot now gives such an argument luxon's `DateTime` when the manifest's schema for it names `DateTime` (`x-spinajs-type`); other `Object` arguments, a required `DateTime | null` among them, are unchanged. A manifest built with `--no-schemas` has no schema to read, so nothing changes there either. Without a manifest nothing changes: write `at?: DateTime`.
