import { describe, expect, it } from 'vitest';
import { removeTitle } from '../src/content/title.ts';

describe('removeTitle', () => {
  it('drops the leading H1 and the blank lines after it', () => {
    expect(removeTitle('# Title\n\n## Next\n\nText.\n')).toBe('## Next\n\nText.\n');
  });

  it('keeps documents that do not start with an H1', () => {
    expect(removeTitle('Intro.\n\n# Title\n')).toBe('Intro.\n\n# Title\n');
  });
});
