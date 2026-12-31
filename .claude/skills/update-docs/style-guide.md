# Style guide

Plain, direct, scannable. A reader finds the answer in seconds.

## Language

- Simple English, present tense, active voice. Second person for instructions: "register the strategy".
- Sentences up to ~20 words. Paragraphs up to 3 sentences.
- One idea per bullet. Lists and tables over prose.
- Start with the point: what it does, then how.
- Concrete over abstract: name the class, the key, the value.
- State limits plainly: "It does **not** generate controllers."
- Words with zero information go: "simply", "just", "easily", "powerful", "seamless", "in order to".

## Structure

- Package README: see [Package page](#package-page). Feature page H1: the feature name.
- A new feature page gets the next free number: `NN-<feature>.md`. The number does not set its place: the sidebar of a package follows the [feature table](#feature-table). In `recipes/`, `docs/examples/`, `docs/recipes/` and a package without a feature table the sidebar follows the numbers.
- Existing files keep their names, because the name is the URL.
- A guide shows the first command before the explanation. A reference page shows the table before the details.
- Bullets by default. A numbered list for how something works, [steps](#steps) for actions the reader does in order.
- Execution flows are numbered steps; each step names the class or method that runs it. A flow with several actors also gets a ` ```mermaid ` `sequenceDiagram`.
- Link with relative paths (`../authz/README.md#anchor`). Link another package's docs instead of restating them.

## Headline

A paragraph below a heading that is bold and nothing else is a headline of the site. Plain text only: no links, no `code`.

```markdown
# Examples

**The framework at a glance. Then one sample per part.**

<The lead.>
```

| Where | The site shows |
| --- | --- |
| Below the H1 or an H2 of the docs home (`## Start here` only), Tooling, Examples and What's new | The headline large, its first sentence in the strong tone and the rest in a soft one. The heading becomes the small label above it |
| Below the H1 of `docs/ai-agents.md` | The headline of the band for AI agents on the docs home, and the second sentence of the title |
| Below the H1 of a guide | The second sentence of the title, in the soft tone: "Getting started. From an empty folder to a tested API." |

- One or two sentences, at most about 60 characters. The lead follows it and does not repeat it.
- Only for pages that people land on. Packages, features and recipes have none.
- Menus, breadcrumbs, links and search keep the text of the heading.

## Package page

`docs/<pkg>/README.md` has one shape for all packages. Start from [templates/package-readme.md](templates/package-readme.md).

| Order | Section | Content |
| --- | --- | --- |
| 1 | `` # `@spinajs/<pkg>` `` | The lead: one paragraph that says what the package does. About 260 characters, 400 at most |
| 2 | `## Install` | The command and what the first sample needs. The rest goes after Quick start |
| 3 | `## Features` | The feature table |
| 4 | `## Quick start` | The smallest working sample |
| 5 | `## Not in this package` | One short paragraph: what a reader would expect here, and where it is |
| 6 | Other sections | "At a glance", extension points and similar |
| 7 | `## Related packages` | One line per package: why it matters here |

Leave out a section that has nothing to say. Facts for contributors go to `packages/<pkg>/CLAUDE.md`.

### Feature table

- The table is the sidebar of the package: the same groups, the same order. A row that links elsewhere, to another package or a section of this page, makes a card only. A page without a row stands at the end, under "More". The sidebar shows the title of the page, not the text of the link.
- The columns are `Feature | What it does`. One row per page, in reading order: a link and one line of text. The site shows each row as a card, and the link covers the card, so the first cell holds one link and nothing else.
- Most packages need one plain table. A package with many pages gets groups: `###` headings, one table each. A group name says what is in it; "Guide" does not.
- The last row of the last group is `[Recipes](recipes/README.md)`, when the package has recipes. It replaces a `## Recipes` section. It makes a card only: in the sidebar the folder `recipes/` is a group of its own after the others.

The text of a row:

- It says what the reader can do, in at most 90 characters.
- It keeps the condition without which the feature does nothing: "needs a build manifest", "needs `@spinajs/http`".
- It starts with "Write" or "Add your own" when the reader has to write the code.
- "All", "every" and "the other packages" need a check. Otherwise write "most".
- Nothing in "Not in this package" contradicts it.

### READMEs in the old shape

`docs-platform/model/src/readmes-not-in-new-shape.ts` names the READMEs whose shape `check:docs` does not check yet. To reshape one, remove its name first; [`check:docs`](#what-fails-the-build) then prints what is left. The list only shrinks: never add a name.

## What's new page

`docs/whats-new-<major>.<minor>.md` answers one question: what can I do now that I could not do before? A patch release gets no page. Model: `docs/whats-new-4.0.md`.

````markdown
# What is new in <major>.<minor>

**SpinaJS <major>.<minor>. <What the release is about, in a few words.>**

<The lead: what the release is about, in two or three sentences.>

## The tour

### <Topic, as short as a menu entry>

<One paragraph: what the reader can do, and what it needs.>

```ts title="src/<file>.ts"
<one sample>
```

Read more: [<page title>](<path>)

## Known limits in <major>.<minor>

- **<What it does not do.>** <What happens instead.>
````

- The most useful topic comes first. Fixes and internal changes stay in the changelog.
- One sample per topic, copied from a `ts sample` block of the linked page: `docs:check` does not read files directly in `docs/`. A topic without a sample is fine. Lines up to about 70 characters show without scrolling.
- How the feature works in full belongs on the linked page, not here.
- Other pages link to a topic by its heading, so a published heading keeps its text.
- Add a line under `## What's new` in `docs/README.md`, newest first.
- The version label, the package count and the links to other releases are computed. Do not write them. No note that the release is not on npm yet either: the label says "(next)" until it is.

## Pages of cards

The site shows a table with exactly these columns as cards, one card per row. With other columns it stays a table.

| Columns | Page |
| --- | --- |
| `Tool`, `What you get`, `Command`, `Packages` | `docs/tooling.md` |
| `Example`, `What it shows`, `Part`, `Packages` | `docs/examples/README.md` |
| `Tool`, `How`, `What it does`, `Where` | `docs/integrations/README.md` |

- The first cell of a tool or an example is one link and nothing else: it covers the card. An integration has its links under `Where`.
- `Part` makes the filter above the examples. Use a part that is there; a new one adds a button.
- `What it shows` of an example is one line of up to 50 characters, and `Packages` names its main package, `@spinajs/<pkg>`.
- The code of an example card stands under `## The code at a glance`: an H3 that is the same link as in the table, then one `ts` block of up to 8 lines and 50 characters per line. Copy it from the example and put `// …` where you leave code out. A row without one is a card without code.

### The map of the framework

Below `## How SpinaJS fits together` in `docs/examples/README.md` the site draws each `###` with a list.

| Markdown | Drawn as |
| --- | --- |
| `1. **Name**: text` | A box, with an arrow to the next one |
| A bullet below a box, `- a · b` | Chips below it: what comes out of this step |
| `- **Name**: a · b` | A box with a chip for each name |
| A numbered list of names without bold | A row of steps |
| `***Name***` in place of the bold name | The green box. One per drawing |

The numbers are the real order. What each step does is on [Core concepts](../../../docs/core-concepts.md), not in the map.

## Diagnostic codes

A new code needs its page, `docs/compiler/diagnostics/<CODE>.md`, and a row in the `README.md` there. The order of the rows is the order of the sidebar.

- A table has the columns `Code`, `Severity`, `Reported by`, `What it finds`. With other columns it gets no filter.
- `Severity` is `error`, `warning` or `info`; two with ` / ` between them, the usual one first.
- `Reported by` is the command, `` `spinajs doctor` `` or `` `spinajs build` ``, with the option it needs, such as `--config`.
- The heading above a table is `<PREFIX> · <subject>`, short enough for the sidebar: up to 25 characters.

The page of a code starts with one paragraph of this form. The site shows the bold text as the lead and the facts as chips; `check:docs` refuses any other form.

```md
**Dependency cycle between services.** Severity: error / warning. Reported by: `spinajs doctor`. A warning when an `optional` edge breaks the cycle.
```

- The bold text says what is wrong, without a verb where it reads well.
- A few words after the severity become a chip too: `Severity: warning, an error from 5.0.`
- When a severity depends on something, say so after the command. Severity and commands are the same as in the row of the index.

## Docs index

`docs/README.md` is also the docs home, the page `/docs/` of the site. The site finds each part by its heading or by the first header of its table. `check:docs` does **not** notice a renamed one: the part disappears from the page or moves.

| Part | Keep | On the docs home |
| --- | --- | --- |
| [Headline](#headline) | Right below the H1 | The headline |
| First paragraph after it | Before the first `##` | The lead, and the description for search engines |
| `## Start here` | The exact heading | The start links and cards, with a headline of its own |
| The table in it | First header `Page` | A link per row, below the search button |
| Each `###` in it | One paragraph, then a list of links | A card. Paragraphs of about 85 characters keep the links of the cards in line |
| Any other `##` with a table | First header `Page` | A card per row, after the areas |
| An area: `##` with a table | First header `Package`, column [`Kind`](#package-kind) | A cell with the number of packages and the first names |

- Under "Start here", link only to pages outside the package folders. `[Doctor](compiler/doctor.md)` there takes `compiler` out of its area and drops its kind. Only `## Guides` and `## What's new` may link into a package folder.
- On `/packages/` the first three areas show their first eight rows and the rest on demand, so put the packages that an app starts with first. An area whose first package is `Tooling` goes last there.
- The band for AI agents comes from `docs/ai-agents.md`: its [headline](#headline), its lead and the code block titled `.mcp.json`. Without that block there is no band.

## Tables

- Configuration: `| Key | Type | Default | Allowed values | Meaning |`, full dotted key path (`authn.session.ttl`).
- Decorators: `| Decorator | Target | Options | Effect |`.
- Services: `| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |`.
- Schema: one table per DB table, `| Column | Type | Meaning |`.
- A wide table scrolls inside its box on the site. Do not split it for its width.

## Code

- ` ```ts sample `: a complete sample carrying its own imports; `npm run docs:check` type-checks these. Use it for examples.
- ` ```ts sample title="src/<file>.ts" `: a sample that shows a whole file; see [File names on code blocks](#file-names-on-code-blocks).
- ` ```ts `: a partial snippet.
- Imports come from the package entry (`@spinajs/<pkg>`), as a user writes them.
- Examples are real tasks ("lock an account after 5 failed logins"), never `foo`/`bar`.
- Antipatterns come as a pair: a ` ```ts ` block with `// Don't` and the reason, then the `// Do` version.
- Inline code for every identifier, config key, path and command.

## Blocks

Every block is plain GitHub Markdown. GitHub renders it, the docs site turns it into the design's block, and `.md` pages, `llms.txt` and the MCP server read the same text.

### Callouts

A GitHub alert: the marker alone on the first quote line, the body below. Markers: `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`, in any case. No custom title, no callout inside a callout.

```markdown
> [!WARNING]
> An array you configure replaces the array a package sets.
```

Pick the marker by what the reader risks:

| Marker | Colour | Use it for |
| --- | --- | --- |
| `[!CAUTION]` | Red | Data loss, a security hole, or an action that cannot be undone. |
| `[!WARNING]` | Orange | A default or behaviour that silently does something else than a reader expects and breaks a production app. |
| `[!NOTE]` | Green | Context a reader needs right at a code sample or table, for example "needs `system.manifest.mode` `prefer` or `require`". |
| `[!TIP]` | Green | At most one per page, in a README Quick start, when it saves real work. |
| `[!IMPORTANT]` | Green | Valid, but the criteria above decide; prefer `[!NOTE]`. |

The label of the box is the marker's word.

- At most two callouts per page. Zero is a good result.
- A callout sits directly after the paragraph, table or code it qualifies.
- `## Important behaviour` stays the default home for ordering, atomicity, caching and failure-mode facts. Move a bullet into a callout only when it meets the criteria above, then delete it from the list: never both.

### File names on code blocks

`title="…"` in the info string, on a fence that shows a whole file:

````markdown
```ts sample title="src/controllers/invoices.ts"
…
```
````

- The title is a relative path: `/` separators, no `..`, no leading `/` or drive letter. Double or single quotes.
- On a ` ```ts sample ` the title also names a `.ts` file, has no spaces and no `./` segment, and is unique on the page.
- Commands that belong to one place can name it: ` ```sh title="ci" `.
- GitHub hides it; the site shows it in a bar above the code. The bar of a block without a title names its language, or `terminal` for ` ```sh ` and ` ```bash `.
- ` ```sh ` holds commands only: the site draws a `$` in front of each one, so do not write it. Environment files are ` ```dotenv `, output and crontab lines ` ```text `.
- The sample checker writes titled samples of one page into one project folder, so they import each other (`../models/invoice.js`).
- A page that shows two versions of one file uses untitled fences with a first-line comment (`// src/index.ts`): two equal titles clash.

### Tabs

Two or more titled fences in a row, with nothing between them, become one code block with tabs. The tab labels are the titles, unique within the set.

````markdown
```ts sample title="src/controllers/invoices.ts"
…
```
```ts sample title="src/index.ts"
…
```
````

- Tabs only for files that belong together: a controller and the `src/index.ts` that boots it.
- To show two titled files one after the other without tabs, put a sentence between them.

### Diffs

A ` ```diff ` fence: lines that start with `-` are red, lines that start with `+` are green.

### Steps

A heading whose text is exactly `Steps`, followed by a numbered list, renders as numbered boxes joined by a line.

````markdown
## Steps

1. Install the driver.

   ```sh
   npm install @spinajs/orm-sqlite
   ```

2. Add the connection to the configuration.
````

- Code and paragraphs between items belong to the step above. Continue the numbering after a code block (`2.`).
- A block after the last item stays below the list, for example the complete sample of a recipe. Indent it to make it part of the last step.
- A `Steps` section that does not start with a numbered list stays a plain section.

### Checklists

A task list below a heading whose items all have this shape becomes rows that a reader can tick. The site adds the progress above the first list, the number of checks per heading and the path of the linked page. The ticks stay in the browser of the reader.

```markdown
- [ ] **Probes are wired.** The liveness probe calls `/telemetry/health`. [Why](deploying.md#health-and-readiness)
```

- The bold title comes first and is unique on the page: the browser finds the tick by it. The link comes last.
- Write `[ ]`, never `[x]`. A list with one item in another shape stays a plain task list.

### File trees

A ` ```tree ` fence for file layouts:

````markdown
```tree
my-app/
  src/
    controllers/
      invoices.ts  # routes
    index.ts
  package.json
```
````

- One entry per line. Depth by two-space indentation or by box-drawing guides (`├── `, `└── `, `│   `); never skip a level.
- Folders end with `/`. ` # text` after a name is a comment.

### Diagrams

A ` ```mermaid ` fence. The site draws it once per theme, at its real size; a wide one scrolls.

- Set no colours in it: they would be the same in both themes.
- Say in the paragraph before it what it shows.
- `check:docs` does not parse diagrams. The site build shows a broken one as code and prints a warning.

### Status lines

A paragraph directly below a heading. Below the H1 it marks the page; below an H2 or H3, that section. The site shows a badge and keeps the sentence after the words.

```markdown
## `<api>()`

Status: Deprecated. Use [`<replacement>`](<page>.md) instead.
```

- Forms: `Status: Experimental`, `Status: Deprecated` (optionally `. <sentence>`), `Status: New in <major>.<minor>`.
- Only for APIs the source marks `@experimental` or `@deprecated`, or added after 4.0.0. 4.0 pages carry no `New` line.

### Package kind

A `Kind` column in the `docs/README.md` tables whose first header is `Package`. The site shows it as a chip on the package overview and on `/packages/`, which lists these tables with the sentence above each one; `llms.txt` and the MCP `list_packages` tool print it.

```markdown
| Package | What it covers | Kind |
| --- | --- | --- |
| [`@spinajs/orm-mssql`](orm-mssql/README.md) | Microsoft SQL Server driver on the `mssql` package | Driver |
```

| Kind | Meaning |
| --- | --- |
| `Core` | Installed for its own feature; owns its contracts and defaults. |
| `Driver` | Plugs one backend or provider into a core package's interface, chosen by configuration (database driver, queue transport, fs provider, session or verification store, email transport, template renderer, log target, config protocol, authn strategy). |
| `Integration` | Connects two spinajs areas (`<area>-http`, `-orm`, `-queue`, `audit-*`, `tenancy-*`, `intl-*`, `*-scheduler`). |
| `Tooling` | Build, test and development tools. |
| `Contracts` | Shared types and wire protocols with little behaviour. |
| `Example` | A runnable example app. |

One package per row. Its text is one line of about 90 characters that says what the reader gets; links to feature pages belong in the package README. The text of a package with `"private": true` starts with "Internal, not published:" or, for an example, "In the repository, not published:".

### What fails the build

`npm run check:docs -w @docs-platform/site`, run in `docs-platform/`, prints each problem with file and line, and nothing else when the docs are clean. It reads only files git tracks: `git add` a new page first. For the folder of a new package, run `npm run docs:gitignore` in the repository root before that.

- A link to a missing page, heading or file.
- An unknown alert marker; a `Status:` paragraph below a heading that matches none of the forms; a title that is not a safe relative path; a repeated title in one tab set; a `tree` fence that skips a level or indents with tabs; a package row with no or an unknown Kind.
- In a package README: the order of sections, the columns and groups of the feature table, the length of the lead and of a row text, a page of the package without a row or with two. A subfolder needs one row, to its `README.md`.
- On the page of a diagnostic code: a first paragraph of another form than in [Diagnostic codes](#diagnostic-codes).
- In a What's new page: no topic under `## The tour`, a topic with two samples or without its last line `Read more:`, a bullet outside the tour that does not start in bold.
- In `docs/README.md`: a `###` under "Start here" without a paragraph, or without a link to a page in `docs/`.

Anything else falls back to plain Markdown.
