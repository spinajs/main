---
"@spinajs/teams": patch
---

A database failure while a team or a group is read is no longer reported as a missing row. `InvitationService.accept` answered `unknown` to a valid invitation while the database was busy, `GroupService` answered "group does not exist" or "no such group", and `restoreTeam` "the parent team is deleted". The error of the database is now thrown as it is, so an HTTP route answers `500` and logs it, and the caller can try again.
