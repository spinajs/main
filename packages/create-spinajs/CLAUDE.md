# create-spinajs

For editing this package. Behaviour and API: [docs/create-spinajs/README.md](../../docs/create-spinajs/README.md).

The files in `templates/` are the first SpinaJS code a user and their coding agent read, and nobody updates them in an
app that was already created.

## Test

From `packages/create-spinajs`: `npx mocha test/<file>.test.ts --grep "<name>" --bail`. The unit tests write apps into a
temporary folder and start no package manager; `run()` takes a fake `Runner`. `npm run test:templates` installs and
boots each app over the network for minutes: leave it to the `create-spinajs` workflow, which runs it on each pull request
that touches `packages/**` and every night, also on PostgreSQL and MySQL. To run it yourself, build the repository first.
`CREATE_SPINAJS_CASES=api-orm:sqlite` picks the cases (`template:db`, comma separated; by default `api:none`,
`api-orm:sqlite` and `full:sqlite`), and `CREATE_SPINAJS_KEEP=1` keeps the apps to look at after the run.

## Invariants

- **Shared sections are identical in every template.** Edit all three copies (`templates/{base,orm,full}/AGENTS.md`,
  `templates/{api,orm,full}/README.md`). `test/scaffold.test.ts` compares `The loop`, `Rules the checks enforce`,
  `Rules for new code` and `Before you write your own` in `AGENTS.md`, and `Telemetry` and `Learn more` in `README.md`. In the first rule, only
  the text after ``HTTP002`).`` may differ.
- **A later layer replaces a whole file**, it never merges. Put new configuration into a file of its own under
  `src/config/`. A change to a `base` file that `orm` or `full` replaces must be made there too.
- **Dot files are spelled with `_`** (`_gitignore`), as npm drops them from the tarball. `{{tokens}}` are filled only in
  `.md` files.
- **No runtime dependencies:** `npm create` installs this package on every use.
- **Packages of an app are listed in `src/package-json.ts`** (`API`, `ORM`, `FULL`, `TOOLS`). `pinned-versions.test.ts`
  accepts only public packages of the fixed changeset group.

## Where a change reaches further

- **A template file added or removed** changes the file lists in `test/scaffold.test.ts` and the tables in
  `docs/create-spinajs/README.md` and `05-api-template.md`.
- **A docs page that moves** breaks generated apps: `test/doc-links.test.ts` checks every link into this repository.
- **A flag** is in `src/args.ts`, its `HELP_TEXT`, and the tables of the docs `README.md` and
  `01-command-line-flags.md`.
