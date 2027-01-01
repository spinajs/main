# @spinajs/fs-ftp

For editing this package. Behaviour and API: [docs/fs-ftp/README.md](../../docs/fs-ftp/README.md). The provider
contract is in [packages/fs/CLAUDE.md](../fs/CLAUDE.md). All calls share one connection; two overlapping commands close it.

## Test

From `packages/fs-ftp`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. `fsFTP.test.ts` needs the FTP server of `test/docker-compose.yml`; the
other files use fakes.

## Invariants

- **One command at a time.** `basic-ftp` closes the connection when a command starts while another runs. A hook uses
  `FtpClient` only inside `_atRoot()`, which queues it, and awaits every command there. Inside the task call no public
  file method and no hook of this provider (`stat()`, `exists()`): it waits for the running task and hangs. Use
  `_findEntry()`.
- **The working directory is shared state.** A task starts in the root, changes to the parent with `_setWorkingDir` or
  `_ensureDir`, then uses `path.basename`.
- **`_findEntry` lists the parent directory** and returns `undefined` for a missing name, `doStat` throws `IOFail` then: `LIST <dir>` answers with the content
  of a directory, not with its entry.
- **`copy` and `move` with `dstFs` call `refuseSameFile` first.** Two entries for one server and one user name the same
  file, and the move would delete it.
- **`fs-temp` is local.** `basic-ftp` uploads from its paths. A hook that needs a temp copy uses
  `withLocalCopies()` of `@spinajs/fs`, which removes it; `doReadStream` removes its own when the stream closes.
- **`exclusive` is a check before `STOR`.** FTP has no create-if-absent, so another client can win the race.
  `doWriteStream` throws; do not add one that ignores `exclusive`.
- **`doWriteStream` is not implemented, so `zip()` and `unzip()` onto FTP fail**: both write through it.

## Where a change reaches further

- The subclasses in [03-extending-the-ftp-provider](../../docs/fs-ftp/03-extending-the-ftp-provider.md) override
  `doWriteStream` with `_atRoot`, and applications override `_restoreRootDir`. A hook that skips `_atRoot` breaks them.
