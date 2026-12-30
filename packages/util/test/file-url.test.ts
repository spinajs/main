import { expect } from 'chai';
import * as sinon from 'sinon';
import { callSite, captureSourceFile, filePathOfUrl } from '../src/index.js';

describe('filePathOfUrl', () => {
  describe('with POSIX rules', () => {
    it('keeps the root of an absolute path', () => {
      expect(filePathOfUrl('file:///home/app/lib/x.js', false)).to.equal('/home/app/lib/x.js');
    });

    it('does not read a top-level directory with a colon as a drive', () => {
      expect(filePathOfUrl('file:///a:b/x.js', false)).to.equal('/a:b/x.js');
    });

    it('decodes an escaped character', () => {
      expect(filePathOfUrl('file:///home/my%20app/x.js', false)).to.equal('/home/my app/x.js');
    });

    it('refuses a url with a host', () => {
      expect(() => filePathOfUrl('file://server/share/x.js', false)).to.throw();
    });
  });

  describe('with Windows rules', () => {
    it('keeps the drive, in forward slashes', () => {
      expect(filePathOfUrl('file:///C:/app/lib/x.js', true)).to.equal('C:/app/lib/x.js');
    });

    it('keeps the server of a UNC path', () => {
      expect(filePathOfUrl('file://server/share/x.js', true)).to.equal('//server/share/x.js');
    });

    it('decodes an escaped character', () => {
      expect(filePathOfUrl('file:///C:/my%20app/x.js', true)).to.equal('C:/my app/x.js');
    });
  });
});

describe('captureSourceFile', () => {
  it('gives the file of the caller', () => {
    expect(captureSourceFile([])).to.equal(filePathOfUrl(import.meta.url));
  });

  it('skips the frames that hold a marker', () => {
    expect(captureSourceFile(['file-url.test'])).to.match(/runnable\.js$/);
  });

  it('gives undefined when no frame is left', () => {
    expect(captureSourceFile(['at '])).to.equal(undefined);
  });
});

describe('callSite', () => {
  const NONE = /^$/;

  /** What callSite() answers when V8 gives these frames. */
  const inStack = (frames: string[], skip: RegExp): string | undefined => {
    const capture = sinon.stub(Error, 'captureStackTrace').callsFake((holder) => {
      Object.assign(holder, { stack: ['Error', ...frames.map((frame) => `    ${frame}`)].join('\n') });
    });
    try {
      return callSite(skip);
    } finally {
      capture.restore();
    }
  };

  it('gives the line of its own caller when nothing is skipped', () => {
    expect(callSite(NONE)).to.match(/^at .*file-url\.test\.ts:\d+:\d+\)?$/);
  });

  it('skips the frames of a package on Windows, on POSIX and as a file url', () => {
    const skip = /[\\/](?:orm|cache-orm)[\\/](?:lib|src)[\\/]/;
    const own = [
      'at Builder.cache (F:\\repo\\packages\\cache-orm\\src\\query.ts:103:55)',
      'at createQuery (/srv/app/node_modules/@spinajs/orm/lib/builders.js:3422:9)',
      'at file:///C:/app/node_modules/@spinajs/orm/lib/model.js:10:1',
    ];
    for (const app of [
      'at listTasks (C:\\app\\src\\tasks.ts:12:5)',
      'at C:\\app\\src\\tasks.ts:12:5',
      'at listTasks (/srv/app/src/tasks.js:12:5)',
      'at async Tasks.list (file:///srv/my%20app/lib/tasks.js:12:5)',
      'at file:///C:/app/lib/tasks.js:12:5',
    ]) {
      expect(inStack([...own, app, 'at main (/srv/app/src/main.js:1:1)'], skip), app).to.equal(app);
    }
  });

  it('leaves the frames of a dependency to the pattern', () => {
    const dependency = 'at map (/srv/app/node_modules/lodash/lodash.js:1:1)';
    const app = 'at listTasks (/srv/app/src/tasks.js:12:5)';
    expect(inStack([dependency, app], NONE)).to.equal(dependency);
    expect(inStack([dependency, app], /[\\/]node_modules[\\/]/)).to.equal(app);
  });

  it('skips node, native code and the frame of a Promise combinator', () => {
    const app = 'at async importTags (/srv/app/src/import.js:30:3)';
    const without = ['at emit (node:events:518:28)', 'at node:internal/main/run_main_module:33:47', 'at Array.forEach (<anonymous>)', 'at new Promise (<anonymous>)'];
    const combinators = ['all', 'allSettled', 'any', 'race'].map((name) => `at async Promise.${name} (index 1)`);
    expect(inStack([...without, ...combinators, app], NONE)).to.equal(app);
  });

  it('gives undefined when no frame is left', () => {
    expect(callSite(/^at /)).to.equal(undefined);
    expect(inStack([], NONE)).to.equal(undefined);
  });

  it('reads as many frames as asked, and leaves the limit of the process as it was', () => {
    const nested = (depth: number, frames?: number): string | undefined => (depth === 0 ? callSite(/nested/, frames) : nested(depth - 1, frames));
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 10;
    try {
      expect(nested(12)).to.equal(undefined);
      expect(nested(12, 30)).to.match(/file-url[.]test[.]ts/);
      expect(Error.stackTraceLimit).to.equal(10);
    } finally {
      Error.stackTraceLimit = limit;
    }
  });
});
