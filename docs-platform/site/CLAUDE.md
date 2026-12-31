# Docs site

Astro with Starlight. The pages are `docs/**/*.md`; the site adds look, navigation and computed facts, no text of its own.
Paths below are inside `docs-platform/site/`, commands run in `docs-platform/`, unless a line says otherwise.

- New text goes to `docs/`. Its rules, and which Markdown gives which block: `.claude/skills/update-docs/style-guide.md` in the
  repository root.
- Use an existing block before you make one. `test/fixtures/design/docs/blocks.md` shows them all.
- Try a Starlight option or variable first, then CSS, then a replaced component.
- Design source: Figma file `spinajs`, pages `Documentation`, `Documentation · Light`, `Documentation · 390`. Values marked
  "not in Figma" in `theme.css` differ on purpose.

## One theme

All pages use one theme. A page, template or component never defines its own colour, font, card or button. When a value or a
part is missing, add it to the file that owns it:

| File | Holds |
| --- | --- |
| `src/theme/theme.css` | Every colour, text style, space and width for both themes, and their mapping to Starlight's variables |
| `src/theme/code-theme.ts` | The look of code blocks. Repeats some colours of `theme.css` |
| `src/theme/diagram-theme.ts` | The look of Mermaid diagrams. Repeats some colours of `theme.css` |
| `src/theme/index.ts` | Fonts, logos, the list of style sheets and of replaced components |
| `src/styles/blocks.css` | Every Markdown block, the page title and lead, badges, previous and next, cards and chips |
| `src/styles/mermaid.css` | The box around a diagram |
| `src/markdown/` | The plugins that turn Markdown into blocks. `astro.config.ts` sets their order; `code-bar.ts` is a plugin of Expressive Code and loaded by `ec.config.mjs` |
| `src/scripts/` | Code tabs, the ticks of a checklist, the boxes that scroll sideways, the filter, the list of packages, the search window and the 404 page |
| `src/navigation/tabs.ts` | Which header tab a page belongs to, the landing page of each tab, and the scopes of the search |
| `src/navigation/shell.ts` | What the header with its search window, the phone menu and the footer share: the tabs, the breadcrumb, what a hit shows of a page, and `release`, the version of the docs. `release?.state === 'released'` once the packages have reached the first documented minor, 4.0.0. `npmUrl` and `npmOrgUrl` are `undefined` until then; never write an npm address elsewhere |
| `src/pages/packages.astro` | The package index at `/packages/`: the tables of `docs/README.md`, read by `src/content/package-index.ts`. The areas of tools go last; the first three areas show eight rows, the others are `<details>`. The rows are `PackageRows.astro`, with the version once it is released. Not in the search, because each package page says the same and more |
| `src/pages/index.astro`, `src/product/` | The product page at `/`, see "Product pages" |
| `src/pages/404.astro` | The page for every address without a page, see "Search" |
| `src/navigation/sidebar.ts` | The sidebars, one per tab and one per package, see below. `current-sidebar.ts` finds the one of a page |
| `src/components/ui/` | The parts that pages are built from, see below |
| `src/components/` | The frame of an article: breadcrumb, contents box for phones, page actions. `PackagePage.astro` is the package page below its lead, `HomePage.astro` the docs home, `DiagnosticsPage.astro` the index of the diagnostic codes, `DiagnosticLead.astro` the top of the page of one code, `WhatsNewPage.astro` the whole What's new page, `LandingPage.astro` the pages Tooling and Examples |
| `src/components/overrides/` | Replaced Starlight components. One that does not wrap the original names the Starlight version it replaces |
| `src/components/MobileMenu.astro`, `SiteFooter.astro` | The top of the phone menu and the footer of the site. `overrides/PageFrame.astro` puts them on every page |
| `src/components/VersionLabel.astro` | The version in the header and the phone menu |
| `public/` | The favicon. |
| `../model/src/page-template.ts` | Which template a page has |
| `../model/src/markdown-conventions.ts` | The syntax of callouts, status lines, tabs and file trees, and their checks |

## Parts for pages

| Part in `src/components/ui/` | Use it for | Not for |
| --- | --- | --- |
| `Hero` | The top of a landing page. It holds the H1, which a `splash` page does not have | Package and guide pages |
| `Section` | A band of a landing page, with an H2. `small` for a title without a headline, slot `aside` for a link or a filter right of it | A heading inside an article |
| `CardGrid` with `Card` | A list of places to go. Titles are H3, so an H2 stands before them. On product pages `large lined` puts the `note` below a line, and `tagline` gives a card a second, larger title line; `large arrows` is for cards that are only links. Several names in `title` become chips: packages that work together | Text without a link, command or `note`, a card outside a grid |
| `Chip`, in `<ul class="dp-chips not-content" role="list">` | A kind, a package, a short link | A status (`dp-badge`), a button, a filter |
| `Label` | The small line above a title. `Hero` and `Section` have it as `label` | A heading |
| `Icon` | Every icon of a page. A new one goes into its list | Decoration |
| `FilterRow` | Filtering a list that is on the page, one row per page. Mark the items with `data-filter`, several values with commas between them, groups with `data-filter-group`, a number that follows the filter with `data-filter-count="<id of the group>"`. A `<details>` around items is open while the filter is in use. `small` for an article | Search over pages |
| `SearchButton` | Opening the search from the docs home or the 404 page | Filtering a list |
| `Button` | An action, or a link that must look like one. `filled` for the main action of a page, `marker` and `large` for the buttons below a headline | Links in text |
| `TextLink` | A link with an arrow on a line of its own, in the colour of the text | Links in text, links in a card |
| `Marker` | The green quarter before a label, a point or a step | An icon |

- The page `/parts/` shows all of them: `npm run preview:fixture -w @docs-platform/site`, or the screenshots with `-- --page parts`. It is
  `test/fixtures/parts.astro` and never gets into the published site. Add a new part or variant there.
- The text of a `Card` and the `lead` slots take inline content only; they stand in a `<p>`.
- A header tab shows only when its landing page exists. For a landing page in `src/pages/` add its id to `ASTRO_LANDINGS` in `src/navigation/shell.ts`.
- `SearchButton` clicks `site-search button[data-open-modal]` in the header; without it the button stays disabled. To open the search with
  a query, set the `value` of the button: `document.querySelector('button[data-opens-search]').value = 'queue retry'`.

## Product pages

A product page is plain Astro without Starlight: a file in `src/pages/` with `ProductLayout` around its bands. `src/product/home/` has the bands of `/`,
each with its texts. The design is the page `Main page` of the Figma file.

- It uses the parts above and the variables of `theme.css`. `:root.product` there gives the parts more room; a value that only product pages need goes into it.
- The page is always light and has no theme switch. `data-theme="dark"` on an element gives it and all inside the dark values: `dark` on `Section`,
  `art="product"` on `Hero`. A new variable that is made from a colour variable has to be set in the block of `--docs-border` too.
- `src/product/links.ts` has the links of the bar, its menus and the footer. A link goes only to a page that exists: `landing-pages.test.ts` checks each one against `docs/`.
- `src/product/facts.ts` computes the numbers. `Digits` draws a number in the digits of the brand, `Point` is an item with a marker, a heading and a sentence, `BandEnd` the last line of a band, with facts and a link.
- `src/product/home/areas.ts` has the texts of the nine area cards. `test/product-areas.test.ts` fails when `docs/README.md` has other areas, or a package on a card is not in its area. It also fails when the docs get a new major: the texts of `WhatsNew.astro` and of the card in `Documentation.astro` are about version 4.
- The bar changes to the phone menu below 64rem and not at a breakpoint of Starlight: from there on its links and buttons fit side by side.
- `<main>` has no `data-pagefind-body`, so the search leaves the page out. Links and menus work without JavaScript; the script in `TopBar.astro` only closes the menus.
- The code in `Start.astro` is one block, as in the design, and not a block of the docs: `Code` of `astro:components` with `productSample` of `code-theme.ts`.
  "Copy" gives the file without the commands around it. The file is read from the template of `create-spinajs`.

## Sidebars

`src/route-middleware.ts` gives each page its sidebar, and previous and next, which follow its order. They skip a page that opens another
sidebar, so they never lead out of a package or a tab. Starlight's own `sidebar` option stays empty.

| Sidebar | Shown on | Groups and order |
| --- | --- | --- |
| A package | Its pages, except those that `tabOf` puts into another tab | The tables under `## Features` of its README, then `recipes/`, then "More" for pages without a row. No feature table: the numbers of the files |
| Tooling | Its landing page has none | The index of the diagnostic codes and the other pages; then a link per H2 with a table in that index, with the number of its codes. On a code its H2 is unfolded. "More" for codes without a row |
| Another tab | The other pages of the tab | Pages directly in `docs/`, the guides, then one group per folder with a README. Order of `docs/README.md`, in a folder the numbers of the files |

- To move a page, change the table, not the site. A guide such as `manifest/deploying.md` stands in the tab "Docs" and in its package.
- A page with one link in the sidebar of its tab, such as What's new, shows none. A `splash` page never has one.
- The link above the list goes one place up: `backLink`.
- The box and "All packages" link to `/packages/`, the box to the area of the package.

## Templates

`templateOf` in `../model/src/page-template.ts` names the template of a page by its path; the page has it as `pageTemplate`. All text
stays in the Markdown of the page. A template places it and adds computed facts. To give a page a template:

1. Add the name and its path to `templateOf`. The type check then asks for the next two.
2. `TEMPLATE_RULES` in `src/content/check-docs.ts`: a check of the Markdown it needs, or `undefined`. A block that is missing is an error
   only when the page makes no sense without it. The rules of a package README are in `../model/src/package-readme.ts`.
3. `STARLIGHT_TEMPLATES` in `src/content/loader.ts`: `splash` for a landing page, else `doc`. A `splash` page has no page title, breadcrumb,
   side columns, page actions, previous and next links or padding, so its component must print the H1 with `Hero`.
4. Choose the component in `src/components/overrides/MarkdownContent.astro`. A landing page goes into the `isLanding` branch. The
   branch of the other pages shows the first paragraph as the lead, then the package chip and the contents box. The default slot is
   the rendered Markdown; `Astro.slots.render('default')` gives it as a string. To place the sections one by one, cut it with
   `splitSections` in `src/content/sections.ts`. `PackagePage.astro` shows how.
5. Add a page to `test/fixtures/design/docs/`. Raise `ENTRY_FORMAT` only when a plugin in `src/markdown/` changes too.

A heading that a component prints is not in "On this page". Add it in `src/route-middleware.ts`, with an id that no Markdown
heading gets.

The What's new page: `WhatsNewPage.astro` makes a tour of each H2 with H3 topics and a band of any other H2. A topic is one piece of
HTML; CSS puts its code block right of the text. `docs/README.md` lists the pages in the order of `whatsNew` in `src/navigation/shell.ts`.

A headline is a bold paragraph below a heading, see "Headline" in the style guide. `src/content/headline.ts` cuts it off the HTML and splits it
into the two tones; `PageTitle.astro` puts it behind the title of an article.

Tooling and Examples: `LandingPage.astro` makes a band of each H2, and on Tooling a link to it at the top. A section without a headline gets a
small title with its first paragraph as the lead; a link that ends this lead without a full stop stands at the right. A section with
`data-filter` values gets the filter there. `remark-system-map.ts` draws the map on Examples. A titled code block stands right of the text up to the first list.

The diagnostic codes: `src/markdown/remark-diagnostic-codes.ts` shapes the tables of `docs/compiler/diagnostics/README.md`, `DiagnosticsPage.astro` puts
the filter above the first one. A severity is a chip, `dp-chip--<severity>` in `blocks.css`. On the page of a code `parseDiagnostic` of the model reads the first
paragraph, and `check:docs` fails when it has another form. The label above the title is the heading of the code in the index.

The package page: `src/markdown/remark-package-sections.ts` titles the command under `## Install` and makes the green box from
`## Not in this package`. The facts go after `## Install`, or above the first section of a README without it. The version is the label
`v4 (next)` until the release, then the number from `package.json`.

The docs home at `/docs/`: `HomePage.astro` prints `docs/README.md` with `parseIndexPage` and `parseIndexGroups` of the model, from the Markdown and not from
the default slot. The lead is also the description for search engines. The table under `## Start here` gives the links below the
search button, each `###` with a paragraph and a list there gives a card, and each other table whose first header is `Page` gives the cards after the
areas. The band for AI agents comes from `docs/ai-agents.md`: headline, lead and the code block with the title `.mcp.json`; without
that block there is no band. The page is not in the search index. Its sections keep the ids of their headings, because the docs MCP server links to them.

Cards come from tables in `src/markdown/remark-feature-cards.ts`: under `## Features`, a table with the columns
`Feature | What it does`, and on any page a table with the columns of an entry in `LAYOUTS`, which says what each column is on the card.
A table with other columns stays a table. The markup is that of `Card.astro`, except that the title is no heading, so it takes no anchor
from a real one, and has the chip on its right. Change both together. Cards of another page are a new entry there. A component does not read cards out of HTML.

## Search

`overrides/Search.astro` is the window, `SearchHit.astro` a row of it, `src/scripts/search.ts` its script. The field and the list of results with
its arrow keys are elements of Pagefind's component UI. Each build writes them to `/pagefind/pagefind-component-ui.js`, so no package has to be installed.

- `PageTitle.astro` gives a page its scope, its label and its place, from `searchHit` in `shell.ts`. Each page is in one scope, see `scopeOf`: "Packages" has only the
  overview pages.
- The results stand in groups, one per scope, the one with the best hit first. "All" shows four per group. Pagefind does not say the scope of a result before it
  loads the page, so the script asks once for the pages of each scope, when the window opens for the first time.
- Without a query the window shows the pages opened from it last, kept in the browser, and the first four rows of `## Start here` in `docs/README.md`.
- Pagefind searches all metadata. New metadata needs a weight in `metaWeights` of `search.ts`: 0 when it is only for display.
- The script fills `SearchHit.astro` with text, except `excerpt`: that is HTML in which Pagefind has escaped the page.
- `data-state` of the dialog says which message shows: `empty`, `found`, `none` or `failed`.
- The 404 page makes a query from the address and shows up to three cards: `src/scripts/not-found.ts`. It takes only hits with a word of the address in
  their title or package name. The script fills the `Card` in the `<template>` of the page.

## Design rules

Colour and shape

- Never write a colour value in a component. Use the `--docs-*` variables.
- Green marks a link, the current place or a small marker. It is never a large strong fill.
- `--docs-accent-ui` is for state (current item, focus), `--docs-accent` for decoration. They differ in the light theme.
- Red and orange belong to callouts, badges and diffs. Always add a word or a sign; colour alone is not enough.
- Corners are `--docs-radius`. No pills, circles, shadows or colour gradients; only the Product menu has a shadow. Hairlines separate, fills group.
- Code blocks are dark in both themes. Inside them use the `--docs-code-*` colours.

Type

- `--docs-font` for sentences. `--docs-font-mono` for what a reader types or looks up, and for small labels.
- Set text with `font: var(--docs-type-…)`, plus `--docs-tracking-…` where one exists.
- Weights 400 and 500 only; no other is loaded. Upper case only for labels, table headers and buttons, set in CSS.
- `--docs-text-soft` is for labels and counts, not for sentences.

Blocks and facts

- The page never scrolls sideways. A wide block scrolls inside its box: add the box to `BOXES` in `src/scripts/scroll-boxes.ts`
  and to the `overflow-x` rule in `src/styles/blocks.css`. A table that is more than 10% too wide gets `data-wide` and wide columns.
- The first paragraph of a page is its lead, unless it ends with a colon. Chips and the contents box go below it: `MarkdownContent.astro`.
- Icons are SVG, not text arrows or emoji.
- Counts, versions, kinds and dates are computed at build. No data source means no number, and an empty block is left out.
- Breakpoints are `50rem` and `72rem`: Starlight has them in its own code. Product pages have two more: `64rem` for the bar, `110rem` for the large headline.

## Accessibility

- Text contrast is 4.5:1; large text, control borders and marks 3:1; in both themes.
- Every control has a visible focus ring (`:focus-visible` in `theme.css`). On code its colour is `--docs-code-accent`; inside a
  scrolling box its offset is negative.
- A click target is at least 24px, 44px in the phone header and menu.
- A box that scrolls can be reached with Tab. A box that fits is not a tab stop.
- One H1 per page. Icons and decoration are hidden from screen readers.
- The page works with the keyboard only and shows all its content without JavaScript.
- A name that differs from the visible text breaks voice control. Prefer the text itself over `aria-label`.
- `test/build/landing-pages.test.ts` runs axe with the WCAG 2.2 A and AA rules over the fixture pages in both themes, also in CI. A new kind of page goes
  into its `PAGES`. Fix a finding in the part that owns it. Only for markup of Starlight or Pagefind: exclude that selector and rule, and say why.
- axe does not judge the focus ring, the order of Tab, whether a name makes sense, or contrast in diagrams and on the titles of code blocks. Check these by hand;
  `test/theme.test.ts` has the colours.

## Prove a change

| Changed | Run |
| --- | --- |
| A colour | `npx vitest run test/theme.test.ts` in `site/`. It checks contrast and the repeated colours. A new pair goes into its `TEXT` or `LARGE` table |
| A style or component | `npm run screenshots -w @docs-platform/site`, about 30 s, then look at `.cache/preview/screenshots/`. Less: `-- --page blocks --theme dark`. It fails on sideways scroll, a wrong header height and console errors |
| A plugin in `src/markdown/` | Its own test, for example `npx vitest run test/remark-steps.test.ts` in `site/`, and an example in `blocks.md`. Raise `ENTRY_FORMAT` |
| Header, sidebar, footer or page markup | `npm run test:build -w @docs-platform/site`, with `DOCS_TEST_PLAYWRIGHT=1` for the tests in the browser |
| Markup, a label, a control or a colour on a page | `npx vitest run --config vitest.build.config.ts test/build/landing-pages.test.ts` in `site/` with `DOCS_TEST_PLAYWRIGHT=1`, about 75 s with its build. A finding names the page, the theme, the rule and the selector |
| Text in `docs/` | `npm run check:docs -w @docs-platform/site`, about 1 minute |
| Anything, once at the end | `npm run typecheck -w @docs-platform/site`, `npx eslint site`, `npm test -w @docs-platform/site` |

`npm run preview:fixture -w @docs-platform/site` serves the fixture pages with search, to click through. They are a small copy, not the
real `docs/`.

## Traps

- **`ENTRY_FORMAT`** in `src/content/loader.ts`: raise it when the stored HTML or entry data changes, for example with `src/markdown/`
  or `code-theme.ts`. CSS and `diagram-theme.ts` do not need it. Otherwise the cache keeps old pages, and the preview does not show that: it starts
  without caches. Two branches that raise it to the same number merge without a conflict, so compare it with the base after
  each merge or rebase and raise it again.
- **One Astro command at a time per checkout.** `build`, `typecheck` and `npm run lint` write the same
  `node_modules/.astro/data-store.json` and break it side by side. Then delete the file. The two preview commands share `.cache/preview/`.
- **CRLF.** On Windows the files in `docs/` can have CRLF line ends. A parser accepts them; a script that edits files keeps them.
- **Search** has no index in `astro dev`: the window says "not available". Use the preview.
- **`button.markdown-copy`** and its text "Copied" stay: `docs-platform/deploy/bin/csp-check.ts` looks for them. It takes the first one on the
  page, which has to be visible at 1280px, and compares all its text, so the icon stands next to the button.
