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

- Package README H1: `` # `@spinajs/<pkg>` ``. Feature page H1: the feature name.
- Feature pages are numbered in reading order: `01-<feature>.md`, `02-<feature>.md`.
- Execution flows are numbered steps; each step names the class or method that runs it. A flow with several actors also gets a ` ```mermaid ` `sequenceDiagram`.
- Link with relative paths (`../authz/README.md#anchor`). Link another package's docs instead of restating them.

## Tables

- Configuration: `| Key | Type | Default | Allowed values | Meaning |`, full dotted key path (`authn.session.ttl`).
- Decorators: `| Decorator | Target | Options | Effect |`.
- Services: `| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |`.
- Schema: one table per DB table, `| Column | Type | Meaning |`.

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

| Marker | Site box | Use it for |
| --- | --- | --- |
| `[!CAUTION]` | Danger | Data loss, a security hole, or an action that cannot be undone. |
| `[!WARNING]` | Caution | A default or behaviour that silently does something else than a reader expects and breaks a production app. |
| `[!NOTE]` | Note | Context a reader needs right at a code sample or table, for example "needs `system.manifest.mode` `prefer` or `require`". |
| `[!TIP]` | Tip | At most one per page, in a README Quick start, when it saves real work. |
| `[!IMPORTANT]` | Note, titled "Important" | Valid, but the criteria above decide; prefer `[!NOTE]`. |

The box title is always the GitHub word (Warning, Caution); the Site box column names only the box colour.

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
- GitHub hides it; the site shows it as the frame title. The sample checker writes titled samples of one page into one project folder, so they import each other (`../models/invoice.js`).
- A page that shows two versions of one file uses untitled fences with a first-line comment (`// src/index.ts`): two equal titles clash.

### Tabs

Two or more titled fences in a row, with nothing between them, become one tab set. The tab labels are the titles, unique within the set.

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

### Steps

A heading whose text is exactly `Steps`, followed by a numbered list, renders as a numbered steps rail.

````markdown
## Steps

1. Install the driver.

   ```sh
   npm install @spinajs/orm-sqlite
   ```

2. Add the connection to the configuration.
````

- Code and paragraphs between items belong to the step above. Continue the numbering after a code block (`2.`).
- A `Steps` section that does not start with a numbered list stays a plain section.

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

### Status lines

A paragraph directly below a heading. Below the H1 it marks the page; below an H2 or H3, that section. The site shows a badge and keeps the sentence after the words.

```markdown
## `<api>()`

Status: Deprecated. Use [`<replacement>`](<page>.md) instead.
```

- Forms: `Status: Experimental`, `Status: Deprecated` (optionally `. <sentence>`), `Status: New in <major>.<minor>`.
- Only for APIs the source marks `@experimental` or `@deprecated`, or added after 4.0.0. 4.0 pages carry no `New` line.

### Package kind

A `Kind` column in the `docs/README.md` tables whose first header is `Package`. The site shows it as a chip on the package overview; `llms.txt` and the MCP `list_packages` tool print it.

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

An unknown alert marker; a `Status:` paragraph below a heading that matches none of the forms; a title that is not a safe relative path; a repeated title in one tab set; a `tree` fence that skips a level; a package row with no or an unknown Kind. Anything else falls back to plain Markdown.
