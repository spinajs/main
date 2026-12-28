---
"@spinajs/orm-mysql": patch
---

`MySqlSSHOrmDriver.openDedicatedConnection()`, which holds the migration lock, opens an SSH tunnel of its own, so a reconnect of
the pool no longer cuts it. A subclass that opens the tunnel in its own `connect()`, eg. for a private key with a passphrase, must
override `openSshClient()` instead: otherwise the dedicated connection cannot log in to the bastion and migrations fail on the lock.
`dedicatedConnectionOptions()` of the SSH driver now returns a promise, so an override of it must be async.
