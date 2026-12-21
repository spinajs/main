---
"@spinajs/users": patch
---

`checkIsBanned()` answers for the users the query matched. Its sub-query compared `users_metadata.user_id` with the metadata row's own `Id` instead of the user's, so it answered from whatever metadata rows happened to share those numbers: usually false for a banned user, and true for every user once any such row existed.
