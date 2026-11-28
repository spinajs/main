---
"@spinajs/http": minor
---
An absent `DateTime` route argument that the manifest declares optional (`@Query() at?: DateTime`, or one with a default value) now reaches the action as `undefined` instead of an invalid `DateTime`, so a default value applies and an action can test `at === undefined`. Before, the action received `DateTime.invalid('no iso or unix timestamp')`, a value that is not a date and that reached a filter or a write unless the action checked `isValid`. A required argument, and every argument when the app runs without a manifest, still receives the invalid `DateTime`. `IRouteParameter` gains `Required?: boolean`, copied from the manifest onto the routes a controller serves (never onto its class descriptor); `undefined` means no manifest describes the argument.
