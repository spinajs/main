---
"@spinajs/http": patch
---
A `DateTime` route argument now accepts only a string or a number. `true`, `false`, an array (also of one element) and an object now answer 400 "Argument '<name>' is not a valid date" instead of reaching the action: before, `{"at": true}` gave 1970-01-01T00:00:01Z, `{"at": []}` the epoch and `{"at": ["1656367511"]}` a valid 2022 date. `null`, an empty and a blank string (`?at=`, `{"at": null}`, `{"at": ""}`, an empty form field, a body field missing beside a second `@Body()`) are now absent, like a missing key, instead of the epoch: an argument the manifest declares optional receives `undefined`, any other the invalid `DateTime` an absent argument always received. `0` stays the epoch.
