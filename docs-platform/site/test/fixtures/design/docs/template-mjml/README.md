# `@spinajs/templates-mjml`

Renders `.mjml` files into responsive, email-ready HTML. The package directory is `packages/template-mjml`; the npm name is `@spinajs/templates-mjml`.

## Install

```sh
npm install @spinajs/templates-mjml
```

## Features

| Feature | What it does |
| --- | --- |
| [Rendering MJML templates](#quick-start) | `Templates.render()` on a `.mjml` file: the Handlebars pass, then the MJML compile |

## Quick start

```xml title="templates/welcome.mjml"
<mjml>
  <mj-body>
    <mj-text>Welcome, {{name}}!</mj-text>
  </mj-body>
</mjml>
```
