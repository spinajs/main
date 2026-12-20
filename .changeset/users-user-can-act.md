---
"@spinajs/users": minor
"@spinajs/users-http": patch
---

New `User.canAct()` tells whether an account may act: not soft deleted, active and not banned. A deleted or inactive user answers `false`; an active user read without `populate('Metadata')` throws `MetadataNotPopulated`, since it would pass as not banned. The queue and workflow principal factories, `UserAccountStatusSource` and users-http's `AccountStanding` use it instead of their own copies of the rule. Their answers do not change for the stored boolean `IsActive`. `AccountStanding` used to require `IsActive === true` and now accepts any truthy value.
