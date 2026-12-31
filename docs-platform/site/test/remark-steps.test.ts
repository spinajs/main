import { parseMarkdown } from '@docs-platform/model/content-rules';
import { describe, expect, it } from 'vitest';
import { remarkSteps } from '../src/markdown/remark-steps.ts';

describe('remarkSteps', () => {
  it('turns a Steps section into one numbered list and keeps code inside the step above it', () => {
    const tree = parseMarkdown('## Steps\n\n1. Install.\n\n```sh\nnpm i @spinajs/http\n```\n\n2. Add a controller.\n\n## Next\n');
    remarkSteps()(tree);
    expect(tree.children.map((node) => node.type)).toEqual(['heading', 'list', 'heading']);
    const steps = tree.children[1];
    expect(steps).toMatchObject({ spread: true, data: { hProperties: { className: ['dp-steps'] } } });
    expect(steps?.type === 'list' ? steps.children.map((item) => item.children.map((node) => node.type)) : []).toEqual([['paragraph', 'code'], ['paragraph']]);
  });

  it('keeps the blocks after the last numbered list below the steps', () => {
    const tree = parseMarkdown('## Steps\n\n1. Install.\n\n```sh\nnpm i\n```\n\n2. Run.\n\nThe whole sample:\n\n```ts\nexport {};\n```\n');
    remarkSteps()(tree);
    expect(tree.children.map((node) => node.type)).toEqual(['heading', 'list', 'paragraph', 'code']);
    const steps = tree.children[1];
    expect(steps?.type === 'list' ? steps.children.map((item) => item.children.map((node) => node.type)) : []).toEqual([['paragraph', 'code'], ['paragraph']]);
  });

  it('leaves a Steps section that starts with a bullet list alone', () => {
    const tree = parseMarkdown('## Steps\n\n- a\n\n1. b\n');
    remarkSteps()(tree);
    expect(tree.children.map((node) => node.type)).toEqual(['heading', 'list', 'list']);
    expect(tree.children[1]?.data).toBeUndefined();
  });

  it('leaves a Steps section that does not start with a numbered list alone', () => {
    const tree = parseMarkdown('## Steps\n\nFirst read this.\n\n1. Then this.\n');
    remarkSteps()(tree);
    expect(tree.children.map((node) => node.type)).toEqual(['heading', 'paragraph', 'list']);
    expect(tree.children[2]?.data).toBeUndefined();
  });
});
