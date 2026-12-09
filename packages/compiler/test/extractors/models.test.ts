import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractModels } from '../../src/extractors/models.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('extractModels', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/pkg-basic/tsconfig.json');
  const ctx = createContext(loaded, 'pkg-basic', 'test/fixtures/pkg-basic');
  const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('model.ts'))!;
  const models = extractModels(ctx, file);
  const post = models.find((m) => m.className === 'Post')!;

  it('finds every @Model', () => {
    expect(models.map((m) => [m.className, m.tableName, m.accessResource])).to.deep.equal([
      ['Tag', 'tags', undefined],
      ['PostTag', 'post_tags', undefined],
      ['Post', 'posts', 'post'],
    ]);
  });

  it('Post columns, relations, connection', () => {
    expect(post).to.deep.include({ id: 'pkg-basic:Post', connection: 'default', accessResource: 'post' });
    expect(post.columns).to.deep.equal([
      { name: 'Id', type: { text: 'number', schema: 'spinajs/pkg-basic/Post_Id' }, primary: true, nullable: false, sql: { family: 'integer', autoIncrement: true, inferred: true } },
      { name: 'Title', type: { text: 'string', schema: 'spinajs/pkg-basic/Post_Title' }, primary: false, nullable: false, sql: { family: 'text', inferred: true } },
      { name: 'Body', type: { text: 'string', schema: 'spinajs/pkg-basic/Post_Body' }, primary: false, nullable: true, sql: { family: 'text', inferred: true } },
      { name: 'PublishedAt', type: { text: 'Date', schema: 'spinajs/pkg-basic/Post_PublishedAt' }, primary: false, nullable: true, sql: { family: 'datetime', inferred: true } },
    ]);
    expect(post.relations).to.deep.equal([
      { name: 'Owner', kind: 'belongsTo', target: 'User', foreignKey: 'owner_id' },
      { name: 'MainTag', kind: 'forwardBelongsTo', target: 'Tag', foreignKey: 'maintag_id' },
      { name: 'Tags', kind: 'hasMany', target: 'Tag', foreignKey: 'post_id' },
      { name: 'AllTags', kind: 'hasManyToMany', target: 'Tag', junction: { model: 'PostTag', sourceKey: 'post_id', targetKey: 'tag_id' } },
    ]);
  });
});
