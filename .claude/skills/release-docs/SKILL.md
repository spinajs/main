---
name: release-docs
description: Prepare the docs for a minor or major SpinaJS release - write the What's new page, list it, and remove statements the release makes false. Use before the version pull request of an X.Y.0 release is merged. Not for patches.
argument-hint: <major>.<minor>
---

# Release docs: $ARGUMENTS

The result is one pull request with text only. It is merged before the version pull request: the test of step 5 fails when the packages reach X.Y.0 and the page is missing.

Write only in `docs/`, in the root `README.md`, and in a skill or `CLAUDE.md` line that the release makes false. Never run `changeset version`, publish, tag or start a release.

## 1. Collect

- The changesets whose front matter says `minor` or `major`. The files in `.changeset/` are everything since the last release. When `npm run version` has already consumed them, read the X.Y.0 sections of `packages/*/CHANGELOG.md`.
- The pages with `Status: New in X.Y`.
- The packages added since the last release: `git log -1 --format=%h -G'"version":' -- packages/di/package.json` gives the commit of that release, `git diff --diff-filter=A --name-only <commit> -- 'packages/*/package.json'` the new packages. Each needs a page and a row with a [kind](../update-docs/style-guide.md#package-kind) in `docs/README.md`; a missing page is a run of the `update-docs` skill.

Done when every `minor` and `major` changeset is marked as topic, limit, upgrade step or changelog only.

## 2. Write the page

Write `docs/whats-new-X.Y.md` as [What's new page](../update-docs/style-guide.md#whats-new-page) in the style guide says.

- A topic is something a reader can do now and could not do before. Several changesets often make one topic. Fixes, internal changes and small options are no topics.
- Check each statement in the source, not in the changeset: a later one can have changed it.
- A topic needs a page to link to. When the feature has none, document it first with `update-docs`.
- A breaking change is an upgrade step. It belongs to `docs/codemods/` or to the page of its package; the What's new page links there from its lead.

| Text | The question it answers |
| --- | --- |
| What's new page | What can I do now? |
| Package page | How does it work now? |
| `CHANGELOG.md` | What changed in this package? Generated, never edited |
| GitHub release | What is in this version, and when did it come out? |

Do not copy text from one of them into another.

## 3. List it

- `docs/README.md`: a line under `## What's new`, newest first.
- The root `README.md`: its "What is new in" link names the newest page.

The site finds the header link, the version label and the links between releases by itself.

## 4. Remove what is no longer true

- `Status: New in` lines that name a release two minors old, or an older major.
- Sentences about the time before this release. Search `docs/` for "not on npm", "Until that release" and "first published with", and for "will be" and "planned" next to a feature that is now there.
- Read `docs/getting-started.md`, `docs/build-to-running-app.md`, `docs/core-concepts.md`, `docs/project-layout.md`, `docs/tooling.md` and `docs/ai-agents.md` in full. No check finds a false sentence there.

At 4.0.0, the notes in `getting-started.md`, `build-to-running-app.md` and `tooling.md` say that packages are not on npm yet. They go in a pull request that is merged after the packages are on npm, because they are true until then.

## 5. Check

From the repository root: `node --test scripts/__tests__/whats-new.test.mjs`.

In `docs-platform/`: `npm run check:docs -w @docs-platform/site`, then `npm run build -w @docs-platform/site` and `npm run preview -w @docs-platform/site`, and look at the page at 1440 and 390 wide.

## 6. Hand over

Branch `docs/whats-new-X.Y`. The pull request names the changesets that became no topic, so that the reader can object. A person approves the text; do not merge it.
