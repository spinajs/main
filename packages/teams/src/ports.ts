import { GLOBAL } from '@spinajs/authz';
import type { AuthzCommand, Principal, ResourceRef } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';

import type { TeamSubject } from './api.js';

/** Where root teams hang: the scope `team:create` is checked at for a root team, and for a team moved to the root. */
export abstract class TeamRootScope {
  /** True for a root scope inside a tenant; `teams.tenancy: true` needs one (TeamsTenancyCheck). */
  public readonly tenancy: boolean = false;

  public abstract root(): ResourceRef;
}

/** Root teams hang directly under `$global`. */
@Injectable(TeamRootScope)
export class GlobalTeamRootScope extends TeamRootScope {
  public root(): ResourceRef {
    return GLOBAL;
  }
}

/** Someone joining a team or one of its groups, and who brings them in. */
export interface TeamAdmission {
  /** Who adds the member; for an accepted invitation, the invitation's creator. */
  readonly actor: Principal;
  readonly subject: TeamSubject;
  readonly teamId: string;
  /** For the owner of a team being created: the scope its creation was judged at, since the team has no row yet. */
  readonly parent?: ResourceRef;
}

/** Asked when someone joins a team or a group, directly or by invitation, after the caller's own checks. */
export abstract class TeamMembershipHook {
  /** Throws to refuse the join; the commands it returns run in the join's batch, as SYSTEM. */
  public abstract admit(admission: TeamAdmission): Promise<readonly AuthzCommand[]>;
}

@Injectable(TeamMembershipHook)
export class NoTeamMembershipHook extends TeamMembershipHook {
  public admit(_admission: TeamAdmission): Promise<readonly AuthzCommand[]> {
    return Promise.resolve([]);
  }
}

/** Where `InvitationService.accept` runs once it knows the token's hash; the default runs it where the caller is. */
export abstract class InvitationAcceptance {
  public abstract within<T>(tokenHash: string, accept: () => Promise<T>): Promise<T>;
}

@Injectable(InvitationAcceptance)
export class AmbientInvitationAcceptance extends InvitationAcceptance {
  public within<T>(_tokenHash: string, accept: () => Promise<T>): Promise<T> {
    return accept();
  }
}
