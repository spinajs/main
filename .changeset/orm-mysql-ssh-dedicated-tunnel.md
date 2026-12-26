---
"@spinajs/orm-mysql": patch
---

`MySqlSSHOrmDriver.openDedicatedConnection()`, which holds the migration lock, opens an SSH tunnel of its own, so a reconnect of
the pool no longer cuts it. A subclass that opens the tunnel in its own way overrides `openSshClient()` instead of `connect()`;
otherwise the dedicated connection logs in to the bastion the stock way.
