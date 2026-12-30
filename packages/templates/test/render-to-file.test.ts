import { expect } from 'chai';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { IRenderOptions, TemplateRenderer } from '../src/index.js';

class GreetingRenderer extends TemplateRenderer {
  public Received: unknown[] = [];

  public get Type() {
    return 'greeting';
  }

  public get Extension() {
    return '.greeting';
  }

  public async render(template: string, model: { name: string }, language?: string, options?: IRenderOptions): Promise<string> {
    this.Received = [template, language, options];
    return `Cześć ${model.name}`;
  }
}

describe('renderToFile of an engine that writes only render()', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'templates-render-to-file-'));
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('writes the text as UTF-8 and creates the output folder', async () => {
    const out = join(folder, 'a', 'b', 'mail.txt');
    await new GreetingRenderer().renderToFile('mail.greeting', { name: 'Anna' }, out);

    expect(await readFile(out, 'utf-8')).to.eq('Cześć Anna');
  });

  it('hands the language and the options to render()', async () => {
    const engine = new GreetingRenderer();
    const options = { redact: ['secret'] };
    await engine.renderToFile('mail.greeting', { name: 'Anna' }, join(folder, 'mail.txt'), 'pl', options);

    expect(engine.Received).to.deep.eq(['mail.greeting', 'pl', options]);
  });
});
