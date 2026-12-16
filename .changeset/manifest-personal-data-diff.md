---
"@spinajs/manifest": minor
"@spinajs/cli": patch
---

`manifest:diff` compares the `personalData` section. A removed or loosened declaration (`erase` from `delete` to `blank`, `retention` removed or longer, `retentionFrom` changed, `category` changed to `credential`, or a newly added model-level `retentionFrom` that moves the start of existing column retentions) is a widening, so `--fail-on widening` fails on it and `--fail-on breaking` does not. The Markdown report names the reason in its own line, `Personal data: a declaration was removed or loosened (see personalData)`; the `Access:` line appears only when access widens.
