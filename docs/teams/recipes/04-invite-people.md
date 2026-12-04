# Invite people by link or email

Let a team admin invite people: a join link to share in chat, or an email invitation bound to one verified address. The person signs in, your accept page sends the token, and `InvitationService` grants the role. Nobody can invite into a role they could not grant themselves.

## When to use

- Admins bring colleagues into a team, or straight into one of its groups.
- A shareable link for an event or a class: many uses, short lifetime.
- A personal invitation that only the owner of one address can accept.

## What you need

- Packages: `@spinajs/teams`, `@spinajs/authz`, `@spinajs/di`; `@spinajs/email` with a connection for email invitations.
- `teams.invitations.secret`: at least 32 characters, no default.
- For email invitations: a registered `VerifiedEmailSource`, and `teams.invitations.url`, the page that accepts.

## Steps

1. Configure invitations. The mail link is `url` with `?token=` added.

```ts sample
const config = {
  teams: {
    invitations: {
      secret: process.env.TEAMS_INVITATION_SECRET,
      defaultTtlHours: 72,
      url: 'https://app.example.com/invitations/accept',
      template: 'teams-invitation',
    },
  },
};

export default config;
```

2. Tell teams which address of a user is verified. Teams ships no `VerifiedEmailSource`: email invitations are refused with `InvalidOperation` until you register one.

```ts sample
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { VerifiedEmailSource } from '@spinajs/teams';

export class AttributeVerifiedEmailSource extends VerifiedEmailSource {
  async verifiedEmail(principal: Principal): Promise<string | undefined> {
    const { email, emailVerified } = principal.attributes ?? {};
    return emailVerified === true && typeof email === 'string' ? email : undefined;
  }
}

DI.register(AttributeVerifiedEmailSource).as(VerifiedEmailSource);
```

3. Create invitations. An email invitation is mailed at once and is single-use by default; a link is unlimited until it expires unless you set `maxUses`. The token comes back once: only its hash is stored.
4. Accept on the page the link points to, as the signed-in user. Map the refusal code to a message; the code is a stable contract, the error message is not.

```ts sample
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { GROUP_MEMBER_ROLE, InvitationRefused, InvitationService } from '@spinajs/teams';
import type { AcceptedInvitation, InvitationRefusal } from '@spinajs/teams';

async function invitations(): Promise<InvitationService> {
  return (await DI.resolve(InvitationService)) as InvitationService;
}

export async function inviteByEmail(admin: Principal, teamId: string, email: string): Promise<void> {
  await (await invitations()).create(admin, { teamId, role: 'team.member', email });
}

/** A link into one group of the team, for up to 30 people, valid for a day. */
export async function workshopLink(admin: Principal, teamId: string, groupId: string): Promise<string> {
  const { token } = await (await invitations()).create(admin, { teamId, groupId, role: GROUP_MEMBER_ROLE, maxUses: 30, expiresInHours: 24 });
  return `https://app.example.com/invitations/accept?token=${encodeURIComponent(token)}`;
}

const MESSAGES: Record<InvitationRefusal, string> = {
  unknown: 'This invitation does not exist.',
  revoked: 'This invitation was withdrawn.',
  expired: 'This invitation has expired. Ask for a new one.',
  used_up: 'This invitation has been used up.',
  email_mismatch: 'This invitation was sent to another address. Sign in with that address.',
  not_a_user: 'Sign in to accept the invitation.',
  inviter_lost_authority: 'The person who invited you can no longer invite. Ask a team admin.',
};

export async function acceptInvitation(user: Principal, token: string): Promise<AcceptedInvitation | { refused: string }> {
  try {
    return await (await invitations()).accept(user, token);
  } catch (e) {
    if (e instanceof InvitationRefused) return { refused: MESSAGES[e.code] };
    throw e;
  }
}
```

5. Let admins manage open invitations: `list` pages through a team's invitations, `revoke` withdraws one, `resend` mails a new token and the old one stops working.

```ts sample
import type { Principal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { InvitationService } from '@spinajs/teams';

/** Withdraws every invitation of the team that is still open. */
export async function revokeOpen(admin: Principal, teamId: string): Promise<number> {
  const invitations = (await DI.resolve(InvitationService)) as InvitationService;
  const { items } = await invitations.list(admin, teamId, { limit: 500, offset: 0 });
  const open = items.filter((i) => i.revokedAt === null && i.expiresAt.getTime() > Date.now() && (i.maxUses === null || i.uses < i.maxUses));
  for (const i of open) await invitations.revoke(admin, teamId, i.id);
  return open.length;
}
```

## How it works

```mermaid
sequenceDiagram
  participant Admin
  participant S as InvitationService
  participant A as AuthzAdmin
  participant User
  Admin->>S: create(admin, input)
  S->>A: dry run of the grant as the admin
  S-->>Admin: invitation and token (mail sent for email)
  User->>S: accept(user, token)
  S->>A: dry run as the inviter again
  S->>A: grant as SYSTEM, reason invitation:id
  S-->>User: teamId, groupId, role
```

- `create` needs `team:invitations.manage` and dry-runs the grant the accept will make, as the inviter. An admin cannot invite into `team.owner`.
- `accept` checks revocation, expiry, the use limit and, for email invitations, that `VerifiedEmailSource` returns the invited address. It judges the inviter again with the inviter's roles at that moment, then grants the role as `SYSTEM`.
- Each user counts once: a second `accept` by the same user returns the same result and uses nothing.

The full flow, the tables and the extension points are on [Invitations](../01-invitations.md).

## Variations

- **Over HTTP.** [`@spinajs/teams-http`](../../teams-http/README.md) ships `POST /teams/:team/invitations`, `POST /invitations/accept` and the list, revoke and resend routes, with rate limits on creating, resending and accepting.
- **Send through another channel.** Replace `InvitationMailer` to post the invitation to a chat or SMS service; see [`InvitationMailer`: custom implementation](../01-invitations.md#invitationmailer-custom-implementation).
- **Invite with a higher role.** `role: 'team.admin'` works when the inviter could grant it, which an owner can.

## Pitfalls

- **A token is a secret.** Do not log it, store it or put it into queued jobs. `resend` instead of creating a second invitation for a lost mail.
- **Rotating `teams.invitations.secret`** makes every open token `unknown`.
- **New users sign up first.** `accept` refuses anyone who is not a signed-in `user` (`not_a_user`): keep the token through your sign-up flow, then accept.
- **Demoting the inviter breaks their open invitations** (`inviter_lost_authority`). Have a current admin create a new one.

## See also

- [Invitations](../01-invitations.md)
- [Create a team and manage its members](01-create-a-team-and-manage-members.md)
- [`@spinajs/email`](../../email/README.md)
