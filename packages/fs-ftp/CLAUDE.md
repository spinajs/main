# @spinajs/fs-ftp

For editing this package. Behaviour and API: [docs/fs-ftp/README.md](../../docs/fs-ftp/README.md). The provider
contract is in [packages/fs/CLAUDE.md](../fs/CLAUDE.md). All calls share one connection; one wrong command order closes
it until the process restarts.

## Test

From `packages/fs-ftp`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. `fsFTP.test.ts` needs the FTP server of `test/docker-compose.yml`; the
other files use fakes.

## Invariants

- **One command at a time.** `basic-ftp` closes the connection for good when a command starts while another runs. Await
  every `FtpClient` call and never run two in `Promise.all`, also in `isSameFile`: a wrapper there can share this
  connection.
- **The working directory is shared state.** A hook starts with `_restoreRootDir()`, changes to the parent with
  `_setWorkingDir` or `_ensureDir`, then uses `path.basename`. A nested `stat()` or `exists()` moves the directory, so
  call it before that sequence, as `doUpload` does.
- **`doStat` lists the parent directory** and returns `null` for a missing name: `LIST <dir>` answers with the content
  of a directory, not with its entry.
- **`copy` and `move` with `dstFs` call `refuseSameFile` first.** Two entries for one server and one user name the same
  file, and the move would delete it.
- **`fs-temp` is local.** `basic-ftp` uploads from its paths. Remove every temp file in `finally`.
- **`exclusive` is a check before `STOR`.** FTP has no create-if-absent, so another client can win the race.
  `doWriteStream` throws; do not add one that ignores `exclusive`.
- **`doWriteStream` is not implemented, so `zip()` and `unzip()` onto FTP fail**: both write through it.

## Where a change reaches further

- The subclasses in [03-extending-the-ftp-provider](../../docs/fs-ftp/03-extending-the-ftp-provider.md) override
  `_restoreRootDir` (reconnect) and every hook that talks to the server (queue). A hook that skips `_restoreRootDir`,
  or a new hook with its own command, breaks them.
