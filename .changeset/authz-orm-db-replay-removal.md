---
"@spinajs/authz-orm": minor
"@spinajs/authz-http": patch
"@spinajs/authz-replay": patch
---

`@spinajs/authz-orm/replay` is removed with `DbDecisionReplay`, `ScopeAttributeHistoryContributor`, `REPLAY_CONFIGURATION_SCHEMA`, `REPLAY_DEFAULTS`, `REPLAY_MAX_CHANGES_LIMIT`, `replayConfig` and the `authz.replay.*` schema; `ColumnHistoryContributor` is no longer exported. Decisions replay over the history trail through the `DecisionReplay` of `@spinajs/authz-replay`, whose limits are `replay.*` and `replay.domains.authz.*`; that package no longer imports the removed subpath. `readDecisionRecord` stays in `@spinajs/authz-orm/audit`. `GET /authz/decisions/:id/explain` uses the registered `DecisionReplay`; the route's boot error names `@spinajs/authz-replay`. Only `v4` had the subpath.

**What can no longer be replayed.** Nothing reads `authz_change_log` any more. A decision made before the history trail began to cover its tables (the first boot with `@spinajs/authz-replay` and its store subpaths) now replays as `unreplayable` (`the <entity> history starts at <instant>`); the removed replay could explain it from `authz_change_log`. If such decisions still matter, replay them with `spinajs authz:replay <id>` on the version before this one and keep the reports. An export of `authz_change_log` keeps the raw rows only: no code replays from it, and a later change drops the table.
