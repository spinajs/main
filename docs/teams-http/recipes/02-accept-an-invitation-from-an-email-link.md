# Accept an invitation from an email link

An admin invites a colleague, the colleague clicks the link in the mail, signs in or signs up, and lands in the team. This recipe builds both ends over HTTP: the admin's invite form and the page the mail link opens, which keeps the token through sign-in and then calls `POST /invitations/accept`.

## When to use

- Admins invite people by email from your client, and the invitee may not have an account yet.
- You hand out a join link (no email) in a chat or on a slide, and the same accept page takes it.
- You want each refusal (expired, withdrawn, wrong address) to show a clear message.

## What you need

- Packages: `@spinajs/teams-http`, `@spinajs/teams`, `@spinajs/email` with a connection for the mails.
- The invitation setup of `@spinajs/teams`: `teams.invitations.secret` and a registered `VerifiedEmailSource` ([Invite people by link or email](../../teams/recipes/04-invite-people.md)).
- A sign-in and a sign-up flow that can send the user back to a path you give, for example the [registration route](../../authn-http/22-registration-route.md).

## Steps

1. Point the mail link at your accept page. The mailer adds `?token=<token>` to `teams.invitations.url`.

```ts sample
const config = {
  teams: {
    invitations: {
      secret: process.env.TEAMS_INVITATION_SECRET,
      url: 'https://app.example.com/join',
      defaultTtlHours: 72,
    },
  },
};

export default config;
```

2. Send invitations from the admin screen. With `email` the server mails the link and only that verified address may accept. Without `email` you get a link to share; its token is in this answer only (sent with `Cache-Control: no-store`), so build the URL now.

```ts sample
interface Invitation {
  id: string;
  teamId: string;
  groupId: string | null;
  role: string;
  email: string | null;
  maxUses: number | null;
  uses: number;
  expiresAt: string;
  revokedAt: string | null;
}

async function createInvitation(teamId: string, body: Record<string, unknown>): Promise<{ invitation: Invitation; token: string }> {
  const res = await fetch(`/teams/${encodeURIComponent(teamId)}/invitations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`invitation refused: ${res.status}`);
  return (await res.json()) as { invitation: Invitation; token: string };
}

export async function inviteByEmail(teamId: string, email: string): Promise<Invitation> {
  const { invitation } = await createInvitation(teamId, { role: 'team.member', email });
  return invitation;
}

/** A join link into one group, for up to 30 people, valid for a day. */
export async function workshopLink(teamId: string, groupId: string): Promise<string> {
  const { token } = await createInvitation(teamId, { groupId, role: 'group.member', maxUses: 30, expiresInHours: 24 });
  return `https://app.example.com/join?token=${encodeURIComponent(token)}`;
}
```

3. On the accept page, move the token out of the address bar into `sessionStorage`, then try to accept. A 401 means the visitor is not signed in: send them to sign in (or sign up) with a way back to this page; `/login?next=` stands for your own sign-in page. The token waits in the tab until they return.

```ts sample
const KEY = 'pendingInvitation';

interface Accepted {
  invitationId: string;
  teamId: string;
  groupId: string | null;
  role: string;
}

type Outcome = { joined: Accepted } | { signIn: string } | { refused: string } | { nothing: true };

const MESSAGES: Record<string, string> = {
  invitation_unknown: 'This invitation link is not valid. A newer mail may have replaced it.',
  invitation_expired: 'This invitation has expired. Ask for a new one.',
  invitation_revoked: 'This invitation was withdrawn.',
  invitation_used_up: 'This invitation has been used up.',
  invitation_email_mismatch: 'This invitation was sent to another address. Sign in with that address, or confirm your email first.',
  invitation_not_a_user: 'Sign in with your personal account to accept.',
  invitation_inviter_lost_authority: 'The person who invited you can no longer invite. Ask a team admin.',
};

export async function acceptFromLink(): Promise<Outcome> {
  const fromUrl = new URLSearchParams(window.location.search).get('token');
  if (fromUrl) {
    sessionStorage.setItem(KEY, fromUrl);
    history.replaceState(null, '', window.location.pathname);
  }
  const token = sessionStorage.getItem(KEY);
  if (!token) return { nothing: true };

  const res = await fetch('/invitations/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (res.status === 401) return { signIn: `/login?next=${encodeURIComponent(window.location.pathname)}` };

  const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | Accepted | null;
  if (res.ok) {
    sessionStorage.removeItem(KEY);
    return { joined: body as Accepted };
  }
  const code = (body as { error?: { code?: string } } | null)?.error?.code ?? '';
  // a spent or unknown token will not get better on a retry; a 429 or a 5xx might
  if (res.status === 403 || res.status === 404 || res.status === 409) sessionStorage.removeItem(KEY);
  return { refused: MESSAGES[code] ?? 'The invitation could not be accepted. Try again later.' };
}
```

4. Act on the outcome: on `joined`, open `/teams/<teamId>` in your app; on `signIn`, redirect; on `refused`, show the message.

5. Let admins manage what is still open: `GET /teams/:team/invitations` lists every invitation of the team, `DELETE /teams/:team/invitations/:invitation` withdraws one, `POST /teams/:team/invitations/:invitation/resend` mails a new token for an email invitation.

## How it works

```mermaid
sequenceDiagram
  participant Admin
  participant API as teams-http
  participant Mail
  participant Page as Accept page
  participant Login as Sign-in flow
  Admin->>API: POST /teams/t1/invitations with email
  API->>Mail: link url?token=...
  Mail->>Page: user opens the link
  Page->>Page: token into sessionStorage
  Page->>API: POST /invitations/accept
  API-->>Page: 401
  Page->>Login: sign in or sign up, next=/join
  Login->>Page: back to /join
  Page->>API: POST /invitations/accept
  API-->>Page: teamId, groupId, role
```

- `POST /teams/:team/invitations` needs `team:invitations.manage` at the team, and `InvitationService` dry-runs the grant as the inviter: nobody invites into a role they could not grant.
- `POST /invitations/accept` checks authentication only; the token is the authorisation. The service checks revocation, expiry, uses and, for an email invitation, that the caller's verified email is the invited one. It judges the inviter again, then grants the role as `SYSTEM`.
- Accepting the same invitation again answers the same and uses nothing, so a retry after a lost answer is safe.
- Refusals answer `{ error: { code } }`: 404 `invitation_unknown`, 409 `invitation_expired` / `invitation_revoked` / `invitation_used_up`, 403 for the rest. The service flow is on [Invitations](../../teams/01-invitations.md).

## Variations

- **More room for big onboarding batches.** `POST /teams/:team/invitations` allows 20 per hour per principal by default; raise it with `teams.http.rateLimit.invite`, as shown on the [package page](../README.md#rate-limits).
- **Another delivery channel.** Replace `InvitationMailer` to post the link to chat or SMS; the accept page stays the same ([`InvitationMailer`: custom implementation](../../teams/01-invitations.md#invitationmailer-custom-implementation)).

## Pitfalls

- **The token is a secret.** Do not log it, send it to analytics or keep it after the accept. The `replaceState` call keeps it out of the history and out of the `Referer` of the next page.
- **A resend kills the old link.** The first mail then answers `invitation_unknown`; tell users to open the newest mail.
- **An unverified address is a mismatch.** A new user who has not confirmed their email gets `invitation_email_mismatch` until they do; send them through your verification flow and back to the accept page. A confirmation link usually opens a new tab, where `sessionStorage` is empty: use `localStorage` when your flow crosses tabs.
- **The accept route is rate limited too**: 10 calls per 10 minutes per principal by default, 429 with `Retry-After` past it. Do not retry in a loop.
- **Lists never carry the token.** A lost link invitation cannot be shown again: revoke it and create a new one.

## See also

- [Invite people by link or email](../../teams/recipes/04-invite-people.md)
- [Invitations](../../teams/01-invitations.md)
- [Build a team admin screen on the routes](01-build-a-team-admin-screen.md)
- [`@spinajs/teams-http`](../README.md)
