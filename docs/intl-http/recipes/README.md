# intl-http recipes

Task-first guides to choosing the request language over HTTP: the browser's `Accept-Language` as a fallback, a language switch that is remembered, and phrase tables for a browser app. Translating in the detected language is covered by [Translate in the language of the current request](../../intl/recipes/03-translate-per-request.md).

| Recipe | Use it when |
| --- | --- |
| [Fall back to the browser's language when the user made no choice](01-fall-back-to-accept-language.md) | First-time visitors should get their browser's language, and only languages you translate may be stored |
| [Let users switch language and remember it](02-switch-and-remember-language.md) | A `?lang=` link should switch the language and keep it for later requests in a cookie |
| [Send the phrase table to a single-page app](03-send-phrases-to-a-frontend.md) | A browser app reuses the server's phrase files and sends its language on every API call |
