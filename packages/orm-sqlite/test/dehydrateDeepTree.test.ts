import { DI } from '@spinajs/di';
import { Connection, Model } from '@spinajs/orm';
import type { IDehydrateOptions, ModelDataWithRelationData } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';

import { bootUow, registerUowConnection, UowNode } from './uowFixture.js';

/** A subclass that post-processes its own dehydration, as `UserBase` filters its metadata. */
@Connection('sqlite')
@Model('uow_node')
class MarkedNode extends UowNode {
  public dehydrateWithRelations(options?: IDehydrateOptions): ModelDataWithRelationData<this> {
    return { ...super.dehydrateWithRelations(options), Marked: true };
  }
}

interface INodeData {
  Name: string;
  Marked?: boolean;
  Children?: INodeData[];
}

function chain(depth: number, make: (i: number) => UowNode = (i) => new UowNode({ Id: i + 1, Name: `n${i}`, parent_id: i })): UowNode {
  const nodes = Array.from({ length: depth }, (_, i) => make(i));
  for (let i = 0; i + 1 < depth; i++) {
    nodes[i].Children.push(nodes[i + 1]);
  }
  return nodes[0];
}

describe('sqlite dehydrateWithRelations() of a deep relation tree', function () {
  this.timeout(30000);

  before(() => {
    registerUowConnection();
  });

  beforeEach(async () => {
    await bootUow();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('dehydrates a 5,000-level chain without overflowing the stack', () => {
    const data = chain(5000).dehydrateWithRelations() as unknown as INodeData;

    let node = data;
    let depth = 0;
    while (node.Children && node.Children.length > 0) {
      node = node.Children[0];
      depth++;
    }

    expect(depth).to.equal(4999);
    expect(node.Name).to.equal('n4999');
  });

  it('gives a three-level tree the same object as before', () => {
    const root = new UowNode({ Id: 1, Name: 'root', parent_id: 0 });
    const a = new UowNode({ Id: 2, Name: 'a', parent_id: 1 });
    const b = new UowNode({ Id: 3, Name: 'b', parent_id: 1 });
    const a1 = new UowNode({ Id: 4, Name: 'a1', parent_id: 2 });
    root.Children.push(a);
    root.Children.push(b);
    a.Children.push(a1);

    expect(root.dehydrateWithRelations()).to.deep.equal({
      Id: 1,
      Name: 'root',
      parent_id: 0,
      Children: [
        { Id: 2, Name: 'a', parent_id: 1, Children: [{ Id: 4, Name: 'a1', parent_id: 2, Children: [] }] },
        { Id: 3, Name: 'b', parent_id: 1, Children: [] },
      ],
    });
  });

  it('applies an omit list to the root only', () => {
    const root = new UowNode({ Id: 1, Name: 'root', parent_id: 0 });
    root.Children.push(new UowNode({ Id: 2, Name: 'a', parent_id: 1 }));

    expect(root.dehydrateWithRelations({ omit: ['parent_id'] })).to.deep.equal({
      Id: 1,
      Name: 'root',
      Children: [{ Id: 2, Name: 'a', parent_id: 1, Children: [] }],
    });
  });

  it('dehydrates a node whose class overrides dehydrateWithRelations() through its own method', () => {
    const data = chain(3000, (i) => (i === 2000 ? new MarkedNode({ Id: i + 1, Name: `n${i}`, parent_id: i }) : new UowNode({ Id: i + 1, Name: `n${i}`, parent_id: i }))).dehydrateWithRelations() as unknown as INodeData;

    const marked: string[] = [];
    let node: INodeData | undefined = data;
    while (node) {
      if (node.Marked) marked.push(node.Name);
      node = node.Children?.[0];
    }

    expect(marked).to.deep.equal(['n2000']);
  });
});
