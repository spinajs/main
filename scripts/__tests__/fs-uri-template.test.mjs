import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/fs-uri-template.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const uri = (name) => [{ messageId: 'uri', data: { name } }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('fs-uri-template', rule, {
  valid: [
    'class Mail { async send(path, model) { return this.Templates.render(`fs://${this.Files.Name}/${path}`, model); } }',
    // template-render and render-pdf: the user names a local file
    'const html = async (input, options) => templates.render(input, loadJsonModel(options.model), options.lang);',
    // a file that is sent, not rendered
    'class FileResponse { async execute(req, res) { const file = await provider.download(this.Options.path); sendFileAt(res, file); } }',
    // the same name in another function
    "const a = async () => { const file = await files.download('a.csv'); return parse(file); }; const b = (file) => templates.render(file, {});",
  ],
  invalid: [
    // EmailSenderSmtp.send()
    { code: 'class Mail { async send(email) { const tfile = await (isString(email.template) ? fs.download(email.template) : fs.download(email.template.file)); return this.Templates.render(tfile, email.model); } }', errors: uri('tfile') },
    { code: "let file; file = await files.download('invoice.pug'); await templates.renderToFile(file, model, target);", errors: uri('file') },
    { code: "await templates.compile(await files.download('invoice.mjml'), 'handlebars', model);", errors: uri("await files.download('invoice.mjml')") },
    // TemplateResponse
    { code: 'class TemplateResponse { async execute() { this.file = isString(t) ? await fs.download(t) : await fs.download(t.template); return htmlResponse(this.file, model); } }', errors: uri('this.file') },
    // htmlResponse() and httpResponse()
    { code: "fs.download('serverError.pug').then((serverErrorFile) => _render(serverErrorFile, { error: err }, 500)).then(() => log());", errors: uri('serverErrorFile') },
    { code: 'fs.download(template).then((file) => { htmlResponse(file, model, options)(req, res); });', errors: uri('file') },
  ],
});
