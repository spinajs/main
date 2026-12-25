---
"@spinajs/templates-puppeteer": minor
"@spinajs/templates-pdf": minor
"@spinajs/templates-image": minor
---

`blockedAddresses` in a renderer's options (`templates.pdf`, `templates.image` or your own key) lists IP addresses and CIDR subnets, v4 and v6, a rendered page may not load from, to keep pages of internal servers out of a PDF or an image. It is empty by default, and nothing changes until you set it. It does not cover everything a page script can open; the docs list the limits.
