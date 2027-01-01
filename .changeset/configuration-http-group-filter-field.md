---
"@spinajs/configuration-http": major
---

`GET /configuration?group=` needs a `configuration:read` grant that reads the field `Group`; otherwise it answers `400` (`Column 'Group' is not answered by this list, so it cannot be filtered on`), like the filters of `GET /users`. The list without `group`, and a grant without a field set, work as before. Breaking: when a role with a field set filters by group, add `Group` to its read fields.
