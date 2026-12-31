---
"@spinajs/teams": major
---

`InvitationService.resend` refuses an invitation that nobody can accept any more with `InvitationRefused` and the code `revoked`, `expired` or `used_up`, as `accept` does. Before, it threw a general `InvalidOperation` for a revoked or expired invitation, which the resend route of `@spinajs/teams-http` answered with `500`; the route now answers the documented `409`. An invitation without uses left was mailed again, although it could not bring anybody into the team; now no mail is sent. Migration: where you catch `InvalidOperation` from `resend()`, catch `InvitationRefused` and read its `code`.
