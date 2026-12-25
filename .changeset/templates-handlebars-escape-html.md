---
"@spinajs/templates-handlebars": major
---

`{{escapeHtml x}}` escapes with Handlebars' own function, so its output is the same as `{{x}}`. An apostrophe is now `&#x27;` (was `&#39;`), and `` ` `` and `=` are escaped too (`&#x60;`, `&#x3D;`). A page looks the same; a test that compares the HTML text needs the new entities.
