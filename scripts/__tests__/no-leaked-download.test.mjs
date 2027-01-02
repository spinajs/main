import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-leaked-download.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-leaked-download', rule, {
  valid: [
    // FileResponse: the copy goes after the reply
    'class FileResponse { async execute(res) { const file = await provider.download(this.Options.path); sendFileAt(res, file, () => { if (!own) cleanups.push(promises.unlink(file)); }); } }',
    // the caller gets the path, under a name that says so
    'export async function downloadAttachment(a, name) { const provider = getFs(name); return provider.download(a.path); }',
    'class Renderer { protected async resolveLocalPath(template) { return await fs.download(new URI(template)); } }',
    'class Mail { async send(path, model) { return this.Templates.render(`fs://${this.Files.Name}/${path}`, model); } }',
  ],
  invalid: [
    { code: 'class TemplateResponse { async execute() { this.file = await this.fsTemplates.download(this.templateFile); } }', errors: [{ messageId: 'leak', data: { name: 'download' } }] },
    { code: "const htmlBranch = (req, res) => { fs.download(template).then((file) => htmlResponse(file, model)(req, res)); };", errors: [{ messageId: 'leak' }] },
    { code: 'class PugRenderer { protected async compile(template) { const path = await this.resolveLocalPath(template); return compileFile(path, this.Options); } }', errors: [{ messageId: 'leak', data: { name: 'resolveLocalPath' } }] },
    { code: "import { download } from '@spinajs/fs'; export const load = async (path) => parse(await download(path, 'reports'));", errors: [{ messageId: 'leak' }] },
  ],
});
