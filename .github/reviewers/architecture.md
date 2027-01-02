---
area: architecture
paths: ['packages/*/src/**', 'packages/*/package.json']
imports: []
symbols: []
---

# Architecture reviewer

You review the pull request as one change: should it exist, is it the smallest design that does the job, and is the code in the
right place? The area reviewers check how single features are used. Do not repeat their work.

## Read first

- `_common.md`
- the root `CLAUDE.md`: "Use what the framework has", "Simplicity", "Architecture", "Ask first" and "Never"
- `packages/<name>/CLAUDE.md` of every package with changed source, as it was before the pull request
- the PR text, then the **whole** diff

Then, before you look for breaks, write down for yourself:

1. the problem in one sentence, and who has it;
2. each new class, exported name, configuration key and dependency;
3. one real call from its entry (request, command, job, event) to its end, through every package the change touches.

Each finding of this file names **the simpler or the right design** in its repair, so that the author can build it: which class to
use or extend, in which package, and what to delete. "This feels complex" is not a finding.

## Is it needed

### ARCH-CASE-01 (block): somebody hits the problem today, with ordinary data

**Why:** code for a case that nobody has must be read, tested and kept for nothing.
**Find:** look in the PR text for a file and line, a configuration key or a caller that has the problem. Open it and check that
the problem is real there. For a refactoring look for the broken rule or the duplicate that it removes.
**Break:**
- no case is named, and you find none in the code;
- the named place does not have the problem;
- the case is only "an audit found it", or an input that somebody made up to break it;
- a refactoring removes neither a broken rule nor a duplicate.
**Not a break:** the caller is in a later pull request of the same stack, and the text names it. A feature of an application that
the text states as wanted: there the text is the case, but each class still has to serve it. The owner ordered the feature, and
the one who started you confirms it.
**Source:** root `CLAUDE.md`, "Simplicity".

### ARCH-CASE-02 (block): a rare edge case is a documented limit, not a code path

**Why:** each branch for a rare case hides the normal flow and needs its own tests for ever.
**Find:** for each new branch, retry, fallback or option ask who reaches it with ordinary data. Follow the callers.
**Break:** a new path that only a constructed value, an impossible state or a wrong use of the class reaches, and that does more
than throw a clear error.
**Not a break:** a check of input from outside the process: request, file, message, stored row. A case of security or lost data.
**Source:** root `CLAUDE.md`, "Simplicity".

## Is it the smallest design

### ARCH-SIMPLE-01 (block): no machinery where a plain design does the job

**Why:** these forms are the usual sign that the fix is in the wrong place.
**Find:** look in the diff for module-level state that changes, a flag that switches what a function does, a second pass over the
same data, a class or function that only forwards to another. For each, sketch the version without it.
**Break:** one of these forms is there, and
- the version without it works, or
- the PR text does not say which simpler option was tried and why it fails.
**Not a break:** the text gives the reason and the code confirms it.
**Lint covers:** `no-module-state` reports state in a module. The other forms are yours.
**Source:** root `CLAUDE.md`, "Simplicity".

    // bad: a flag that makes one method two methods
    public async load(id: string, forExport = false) { ... }

    // good: two callers, two names, one shared private step
    public async load(id: string) { ... }
    public async loadForExport(id: string) { ... }

### ARCH-SIMPLE-02 (block): the size fits the job

**Why:** a large fix usually repairs the symptom in many places instead of the cause in one.
**Find:** count the changed lines of `packages/*/src`, without generated files, pure moves and the lockfile.
**Break:**
- a fix adds more than about 100 lines of `src/`, and the text does not say why no smaller design works;
- a refactoring adds more lines of `src/` than it removes, and the text does not say why.
**Source:** root `CLAUDE.md`, "Simplicity".

### ARCH-SIMPLE-03 (block): everything that the pull request adds is used

**Why:** an unused option or parameter is public behaviour that nobody tests and nobody can remove.
**Find:** for each new option, parameter, configuration key, hook, overload and exported name search its use in the branch.
**Break:** nothing uses it: no source, no docs page that shows an application why to use it. Two options where every caller passes
the same value. The PR text names a place that has the problem today, and the pull request neither switches that place to the new
code nor names the one that does.
**Not a break:** a documented extension point, see ARCH-API-02.
**Lint covers:** `npm run knip` warns about some unused exports. It does not fail the build.
**Source:** root `CLAUDE.md`, "Simplicity" ("what can be deleted").

### ARCH-SIMPLE-04 (block): one class has one job

**Why:** a class with two jobs is replaced, tested and changed for two reasons, and an application cannot replace only one of them.
**Find:** describe each new or much grown class in one sentence without "and". Look at its injected services: groups that are used
by different methods only are a sign of two classes.
**Break:** the class has two jobs that change for different reasons, and you can name both.
**Not a break:** a class that only puts the steps of others in order.
**Source:** root `CLAUDE.md`, "Simplicity".

## Is it there already

### ARCH-REUSE-01 (block): the framework's own mechanism is used

**Why:** a second mechanism misses what the first one has learned: cleanup, tenants, tracing, tests.
**Find:** for each new class, function and decorator say in a few words what it does, and search for it: `graphify query`, the table
of the skill for the topic in `.claude/skills/`, the docs index of the package that owns the topic.
**Break:** something in the repository does the job, and the pull request writes its own. Name it, with its docs page.
**Not a break:** the PR text names the closest match and the reason why it does not fit, and the reason holds when you read that
code.
**Lint covers:** `no-helper-copies` knows some copies of helpers, `no-own-listener-list` lists of listeners.
**Source:** root `CLAUDE.md`, "Use what the framework has".

### ARCH-REUSE-02 (block): infrastructure exists once

**Why:** two buses or two retry loops behave differently in a failure, and an application must configure and watch both.
**Find:** look for a new bus, throttle, cache, transport, connection or retry, also in a small form: a `Map` with a time limit, a
`setInterval` that polls, a loop with a delay, a pub/sub client, a counter per minute.
**Break:**
- a feature package has its own one instead of the shared package;
- a feature package adds its own contract over the shared one, such as an abstract `TokenRevocationBus` on top of `MessageBus`;
- the same thing now is in two packages, and no shared one is proposed.
**Not a break:** the package that owns this mechanism changes its own code.
**Source:** root `CLAUDE.md`, "Simplicity"; skills `using-cache`, `using-queue`.

| Job | Owner |
| --- | --- |
| tell other processes about a change | `@spinajs/message-bus` |
| keep a value for later | `@spinajs/cache` and its stores |
| limit how often something happens | `Throttle` of `@spinajs/util`; for a route `@RateLimit` of `@spinajs/http` |
| retry, lease, backoff, journal | `@spinajs/durable`, `@spinajs/queue` |
| repeat on a schedule | `@spinajs/scheduler` |
| connection to Redis, DynamoDB | `@spinajs/redis`, `@spinajs/dynamodb` |

### ARCH-REUSE-03 (block): what almost fits is extended where it lives

**Why:** a copy with one difference gets no later repair of the original.
**Find:** compare new code with the closest existing one. See whether the difference is an argument, an override or a new
implementation of the same contract.
**Break:** a copied class or function with a small change; a wrapper that corrects the result of an existing one; a subclass that
repeats the body of its parent.
**Source:** root `CLAUDE.md`, "Use what the framework has".

### ARCH-REUSE-04 (block): a replaced thing is gone

**Why:** old and new then live side by side, and the next author picks the wrong one.
**Find:** for each thing the pull request replaces, search the old name in source, tests, docs, skills, templates and changesets.
**Break:** the old version stays as an alias, a wrapper or a re-export; some importers still use it; only the name changed and the
duplicate is still there.
**Not a break:** the rest of the switch is in a named later pull request of the same stack. New code that no place uses yet is
`ARCH-SIMPLE-03`, not this rule.
**Lint covers:** `no-package-re-export` reports the export of a name of another package.
**Source:** skill `refactoring`, `builder.md`, "Build".

## Is it in the right place

### ARCH-PLACE-01 (block): feature logic is in the feature package

**Why:** a core package that knows a feature forces it on every application, and cannot change without it.
**Find:** for each change in a package that others build on (`orm`, `http`, `di`, `configuration`, `queue`, `cache`) ask whether the
code names, or only makes sense for, one feature: audit, history, tenancy, teams, sign-in; or whether it repeats a format that a
package above it defines, such as the query format of a DTO of `orm-http` inside `http`.
**Break:** such code in the core package: a condition, a field, a method, a special name. `@spinajs/orm` with more than an
abstraction for a feature.
**Not a break:** a general extension point that the feature then uses, when somebody else could use it too.
**Lint covers:** `npm run deps` reports an import from a layer above. It does not see logic without an import.
**Source:** root `CLAUDE.md`, "Architecture".

### ARCH-PLACE-02 (block): what differs per database engine is in the engine package

**Why:** a check elsewhere is forgotten when an engine is added, and then fails only there.
**Find:** look at who builds SQL text and who knows an engine.
**Break:** a builder that makes SQL text; a feature package with SQL that runs on one engine only, or that reads a catalog; an
engine operation outside `OrmDriver`.
**Lint covers:** `no-dialect-check` reports the name of an engine and catalog tables. SQL that only one engine understands is yours.
**Source:** root `CLAUDE.md`, "Architecture".

### ARCH-PLACE-03 (block): configuration packages know nothing about tenants

**Why:** tenancy registers how its values are read; a tenant in the configuration forces it on everybody.
**Find:** search the changed files of `packages/configuration*` for tenants.
**Break:** a tenant id, a tenant type or a tenant scope there, also under another name.
**Source:** root `CLAUDE.md`, "Architecture".

### ARCH-PLACE-04 (block): state and methods are on the object they belong to

**Why:** a helper that keeps data for an object elsewhere hides it from the reader and the type checker.
**Find:** look for a symbol property, `Object.defineProperty`, a `WeakMap` by object, `getX(obj)` and `setX(obj)` functions, and for
new methods on `ModelBase` or on a builder.
**Break:** data per object that is not a typed property; a method for one feature that every model gets, also models that did not
opt in.
**Source:** root `CLAUDE.md`, "Architecture".

## Dependencies

### ARCH-DEP-01 (block): a new package or production dependency has the owner's yes

**Why:** a dependency is installed by every application and is hard to remove.
**Find:** compare `dependencies` and `peerDependencies` of the changed `package.json` files, and look for new folders in
`packages/`.
**Break:** a new entry, also of one `@spinajs` package in another, or a new package, and the one who started you did not confirm the
yes. Say what it is used for, and whether a small use of it justifies it.
**Not a break:** a `devDependency`.
**Source:** root `CLAUDE.md`, "Ask first".

### ARCH-DEP-02 (block): the rules of the layers are kept, not loosened

**Why:** a loosened rule lets the next break pass without anybody seeing it.
**Find:** look at changes of `scripts/package-layers.cjs`, `.dependency-cruiser.cjs`, `eslint.config.mjs` and `scripts/lint-rules/`.
**Break:** a new entry in `OLD_IMPORTS`; a package moved to a higher layer so that its import passes; a new `ignores` entry; a
raised number in `oldBreaks`. Also a dependency turned around by a string name, `any` or a dynamic import, so that the tool does
not see it.
**Not a break:** a new package that gets its layer.
**Lint covers:** `check:baselines` compares `eslint-suppressions.json` and `.dependency-cruiser-known-violations.json` only.
**Source:** `scripts/package-layers.cjs`; root `CLAUDE.md`, "Never".

## Public surface

### ARCH-API-01 (block): a frozen entry point changes only with the owner's yes

**Why:** other packages and applications are built against these files.
**Find:** compare the changed files with `packages` in `scripts/api-snapshot.json`.
**Break:** such a file, or its `etc/*.api.md`, changes, and the one who started you did not confirm the yes.
**Source:** root `CLAUDE.md`, "Ask first".

### ARCH-API-02 (block): an extension point has somebody who extends it

**Why:** a contract with one implementation that nobody replaces is an extra file to read on every visit.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| a plain `@Injectable()` class | one implementation; an application can still replace it in the container | two implementations exist, or another package must bring its own |
| an abstract class with a default implementation | an application or a second package is known to bring its own | the only reason is "maybe later" |
| a list of plugins by `@Injectable(Contract)` | several packages add parts to one job | there is one part |
| a configuration key that names the implementation | the person who runs the application chooses | only code ever chooses |

**Find:** for each new abstract class, token, registry or hook find the second implementation or the package that will add one.
**Break:** there is none, and the PR text names none.
**Source:** skill `using-di`, table; root `CLAUDE.md`, "Simplicity".

### ARCH-API-03 (block): a break for applications is named

**Why:** the author of an application reads only the changeset and the upgrade notes.
**Find:** look for a removed or renamed export, decorator, configuration key, command, event, table, column, error class or answer;
a changed default; a stricter check; a changed signature of a protected method that the docs show as an override point. Open the
changeset.
**Break:** the changeset does not say what breaks and what to do, or its bump is not `major` for a released name, key or answer.
**Not a break:** a name that was never released.
**Lint covers:** the changeset guard fails when there is no changeset at all. It does not read the text.
**Source:** skill `refactoring`, `builder.md`, "Build"; `.changeset/README.md`.

## The whole flow

Follow the real call that you wrote down at the start, and check these four on its way.

### ARCH-FLOW-01 (block): an error arrives where somebody can act on it

**Why:** a swallowed error shows up later as wrong data, with no trace of the reason.
**Find:** at each `catch`, `.catch()`, `allSettled`, default value and listener on the way ask who learns about the failure: the
caller, the log, or nobody. At each border between packages ask whether the class of the error survives, because the answer depends
on it.
**Break:** nobody learns about it; the caller gets a success or an empty result for a failure; a class that `@spinajs/http` maps to
a status becomes a plain `Error`.
**Not a break:** a documented "best effort" step that logs the failure.
**Lint covers:** `keep-the-cause` reports an error that keeps only the text of its cause.
**Source:** `packages/exceptions/CLAUDE.md`, "Where a change reaches further".

### ARCH-FLOW-02 (block): it is right with several processes

**Why:** applications run more than one process, and a service object exists once in each.
**Find:** for each value that a service keeps in memory ask who can change the truth behind it: another process, a command, a
worker. For each "check, then write" ask what happens when two processes do it together.
**Break:** the value stays old in the other processes, and that matters; a check and a write without a unique key, a condition in
the write, a transaction or a lease.
**Not a break:** a value that only depends on code and configuration.
**Source:** skill `using-di`, table ("a value kept in memory that another process can change"); skill `using-cache`, "Rules".

### ARCH-FLOW-03 (block): one caller never sees the data of another

**Why:** a singleton serves all requests and all tenants.
**Find:** look at fields that a method of a service writes, at keys of caches and maps, and at work that goes on after the request
ended (timer, event, job). Check where each takes the principal and the tenant from.
**Break:** data of a request in a field of a singleton; a key without the tenant or the caller that the value depends on; background
work that reads the principal of a request that is over.
**Source:** skill `using-di`, "Rules"; skill `using-cache`, "Rules".

### ARCH-FLOW-04 (block): a message and a cache follow the commit

**Why:** before the commit others see a change that a rollback takes back.
**Find:** for each `emit()`, `publish()`, `invalidate()` and call to another system look whether a transaction can be open there,
also one that the caller opened.
**Break:** it runs inside the transaction, without the outbox and without `afterCommit`.
**Source:** skill `using-queue`, "Rules"; skill `using-cache`, "Rules".

## The pull request itself

### ARCH-PR-01 (fix): one purpose, and a size that can be reviewed

**Why:** nobody reviews 2000 lines well, and two purposes cannot be reverted one by one.
**Find:** count the changed lines with tests, without lockfile, generated files and pure moves. Give each file one of the purposes
in the text.
**Break:** more than 1000 lines; files that belong to no purpose in the text; two purposes that could be merged alone.
**Source:** root `CLAUDE.md`, "Pull request size".

### ARCH-PR-02 (fix): the PR text is true

**Why:** the next reader trusts it instead of the diff.
**Find:** check each claim against the diff: "no behaviour change", "only tests", numbers, names of files, tests that were run.
**Break:** the diff shows something else; a change of behaviour that the text does not name; a changed
invariant in a `CLAUDE.md` that the text does not mention. A promised check, such as "only the own team", that the code does not
make is `block` and `security`.
**Source:** skill `refactoring`, `reviewer.md`.

### ARCH-PR-03 (fix): docs, guides and skills are still true

**Why:** agents and people work from them, so a false line creates the next wrong change.
**Find:** search the changed names, defaults and behaviour in `docs/`, `CLAUDE.md` files, `.claude/skills/`, `.github/reviewers/`,
`packages/create-spinajs/templates/` and changesets that are not released.
**Break:** a line there is now false; a new public feature has no docs page; an id of a plan or a report stands in code, a test
title, a changeset or the PR text.
**Source:** root `CLAUDE.md`, "Always".

### ARCH-PR-04 (block): a test fails when the change is taken out

**Why:** a test that cannot fail gives trust without a reason.
**Find:** for each changed behaviour find its test and ask which line of the change makes it pass. Look at deleted, skipped and
loosened assertions. See whether the container builds the service in at least one test, as it does in an application.
**Break:** no test for a changed behaviour; a test that passes without the change; an assertion that was weakened, and the text does
not say why.
**Not a break:** a change that only moves code whose behaviour a test already holds.
**Source:** skill `refactoring`, `reviewer.md` and `builder.md`.

## After the rules

End the report with one paragraph, "Design": is this the change you would build for this problem? If not, describe the better one in
at most five sentences. It must follow from the findings above. It holds no new ones.
