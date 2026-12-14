# http-socket recipes

Task-by-task guides to `@spinajs/http-socket`: live updates through rooms, authenticating connections, permission checks on commands, stream replies, and writes that survive drops and reloads.

| Recipe | Use it when |
| --- | --- |
| [Push live updates to the members of a room](01-push-live-updates-to-a-room.md) | Users watch the same channel, document or board and must see changes without polling |
| [Authenticate socket connections and close revoked ones](02-authenticate-connections-and-close-revoked-ones.md) | Devices or services connect with a credential of your own, and a revoked one must end its open sockets |
| [Authorize socket commands with permissions](03-authorize-commands-with-permissions.md) | Socket commands touch rows only some users may read or change, or return fields some may not see |
| [Stream a large result in chunks the client can keep up with](04-stream-a-large-result.md) | A command answers an export, a report or a live feed too large or too long for one reply |
| [Make socket writes survive drops and reloads](05-make-writes-survive-drops-and-reloads.md) | A client works offline and its writes must run once and in order when it reconnects |
