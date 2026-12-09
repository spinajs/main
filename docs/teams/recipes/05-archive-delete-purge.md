# Archive, delete and purge teams

Retire a team in three steps of increasing finality: archive it (read-only, reversible), delete it (hidden, restorable during a grace period) and purge it (gone for good, with its sub-teams, groups and invitations). Listen for the purge to remove your own data with it.

## When to use

- A project ends but its history must stay readable: archive.
- A user deletes a workspace and may change their mind: soft delete with a grace period.
- Deleted teams must disappear from the database after a retention period: a scheduled purge.

## What you need

- Packages: `@spinajs/teams`, `@spinajs/authz`, `@spinajs/di`; `@spinajs/authz-abac` for the archive freeze.
- `teams.deletion.graceDays` (default `30`): how long a deleted team waits before `purgeDue` removes it.
- A scheduler or cron that calls `purgeDue`, for example [`@spinajs/scheduler`](../../scheduler/README.md).

## Steps

1. Archive and unarchive. Both need `team:archive`, which only `team.owner` holds. An archived team and its groups refuse creates and updates; the team stays readable and deletable.
2. Delete softly with `deleteTeam` (`team:delete`). Move or delete live sub-teams first. Bring the team back with `restoreTeam` during the grace period.
3. Purge the teams whose grace period is over from a scheduled job with `purgeDue`. It runs as the system and needs no actor.

```ts sample
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { TeamService } from '@spinajs/teams';
import type { PurgeReport, TeamView } from '@spinajs/teams';

async function teams(): Promise<TeamService> {
  return (await DI.resolve(TeamService)) as TeamService;
}

export async function closeProject(owner: Principal, teamId: string): Promise<TeamView> {
  return (await teams()).archiveTeam(owner, teamId);
}

export async function reopenProject(owner: Principal, teamId: string): Promise<TeamView> {
  return (await teams()).unarchiveTeam(owner, teamId);
}

export async function deleteWorkspace(owner: Principal, teamId: string): Promise<void> {
  await (await teams()).deleteTeam(owner, teamId);
}

export async function undoDelete(owner: Principal, teamId: string): Promise<TeamView> {
  return (await teams()).restoreTeam(owner, teamId);
}

/** Run nightly. A team whose purge fails is logged, listed in `failed` and retried on the next run. */
export async function nightlyPurge(): Promise<PurgeReport> {
  return (await teams()).purgeDue();
}
```

4. Remove your own team data when a team is purged. Each purge publishes a `TeamPurged` event to every `AuthzEventSink` after it commits. `data.teams` lists the purged team and all its sub-teams.

```ts sample
import { AuthzEventSink } from '@spinajs/authz';
import type { AuthzEvent } from '@spinajs/authz';
import { Injectable, Singleton } from '@spinajs/di';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { TEAM_PURGED_EVENT } from '@spinajs/teams';

@Model('team_settings')
export class TeamSettings extends ModelBase<TeamSettings> {
  @Primary()
  public team_id!: string;

  public theme!: string;
}

@Singleton()
@Injectable(AuthzEventSink)
export class TeamDataCleanup extends AuthzEventSink {
  async publish(events: readonly AuthzEvent[]): Promise<void> {
    for (const event of events) {
      if (event.type !== TEAM_PURGED_EVENT) continue;
      const teams = event.data.teams as readonly string[];
      await TeamSettings.destroy().whereIn('team_id', [...teams]);
    }
  }
}
```

## How it works

```mermaid
stateDiagram-v2
  [*] --> Live: createTeam
  Live --> Archived: archiveTeam
  Archived --> Live: unarchiveTeam
  Live --> Deleted: deleteTeam
  Archived --> Deleted: deleteTeam
  Deleted --> Live: restoreTeam
  Deleted --> [*]: purgeTeam or purgeDue
```

- `archiveTeam` stamps `archived_at` and sets the authz scope attribute `archived`. The shipped ABAC policies deny `*:create` and `*:update` on the team and its groups, and `*:delete` on its groups. `team:archive` matches neither, so the team can be unarchived. Add the same condition for your own team-owned types; see [Put your own resources under a team](03-team-owned-resources.md).
- `deleteTeam` stamps `deleted_at` and sets `archived`, so the team is frozen during the grace period. Every service treats it as missing (`ResourceNotFound`), and `listTeams` and `teamsOf` leave it out. Its slug stays taken. `restoreTeam` brings back the archive state the team had.
- `purgeDue(now)` purges every team deleted at least `graceDays` before `now`. Each purge runs in one transaction: invitations, groups bottom-up, then the team, sub-teams first; authz-orm forgets their scopes. `purgeTeam(actor, id)` does the same for one deleted team at once and returns the purged ids.
- The `TeamPurged` event is published after the commit. A sink that throws is logged; the purge stays.

## Variations

- **Purge on request.** An owner who confirms "delete forever" calls `purgeTeam(owner, id)` on a team already deleted; it throws `InvalidOperation` for a live team.
- **No grace period.** `teams.deletion.graceDays: 0` lets the next `purgeDue` run remove every deleted team.
- **Over HTTP.** [`@spinajs/teams-http`](../../teams-http/README.md) maps archive, unarchive, delete and restore to `POST /teams/:team/archive`, `POST /teams/:team/unarchive`, `DELETE /teams/:team` and `POST /teams/:team/restore`. It has no purge route: purge from a job.

## Pitfalls

- **Archiving needs `@spinajs/authz-abac`.** Without an ABAC model the policies are not evaluated and archived teams stay writable.
- **The purge deletes only what teams owns.** Rows of your models under a team stay unless a sink removes them; the sink also receives every other authz event, so filter by `TEAM_PURGED_EVENT`.
- **A sink failure does not undo the purge.** Make the clean-up safe to repeat, or record the failed ids and retry them.
- **Restore parents first.** `restoreTeam` refuses a sub-team whose parent is still deleted.

## See also

- [`@spinajs/teams`](../README.md)
- [AuthzAdmin and `AuthzEventSink`](../../authz/10-authz-admin.md#authzeventsink-custom-implementation)
- [ABAC policies](../../authz-abac/02-policies.md)
