---
"@spinajs/intl-orm": major
---

Only a model whose primary key is one integer column is translated, because `intl_resources.ResourceId` holds one integer. For a model with `@Translate()` columns and a composite, string or UUID key:

- A select in a request in another language shows the default-language text and gives no error. A row with a composite key showed the translations stored under the first column of its key before, which can belong to another row. The same holds for such a model that another model populates.
- `translate()` of a query or a row and `setLanguage()` throw `InvalidOperation`, for every language, the default one too.
- An update that changes a `@Translate()` column in another language throws `InvalidOperation` before the row is written. An update of other columns works as before.

What to do: search your models with `@Translate()` columns for such keys. Give a translated model an integer primary key, and store its translations under that key. Or remove `@Translate()` from its columns and the calls that throw.

On SQLite, translations of a model with a string or UUID key could be stored and shown before, because SQLite keeps text in the integer column. Now a read shows the default-language text and saving a translation throws. The stored rows stay in `intl_resources`.
