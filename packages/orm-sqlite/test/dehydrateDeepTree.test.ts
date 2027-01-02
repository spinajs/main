import { DI } from '@spinajs/di';
import { Connection, Model, OrmException, StandardModelWithRelationsDehydrator } from '@spinajs/orm';
import type { IDehydrateOptions, ModelBase, ModelDataWithRelationData } from '@spinajs/orm';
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

/** A registered dehydrator that post-processes every model it dehydrates. */
class StripName extends StandardModelWithRelationsDehydrator {
  public dehydrate(model: ModelBase, options?: IDehydrateOptions) {
    const data: Record<string, unknown> = super.dehydrate(model, options);
    delete data.Name;
    return data;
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

  it('adds the properties _alsoOutput names, on a nested row too, unless the omit list names them', () => {
    const root = new UowNode({ Id: 1, Name: 'root', parent_id: 0 });
    const child = Object.assign(new UowNode({ Id: 2, Name: 'a', parent_id: 1 }), { extra: { read: true }, other: 1 });
    child._alsoOutput = ['extra'];
    root.Children.push(child);

    expect(child.dehydrate()).to.deep.equal({ Id: 2, Name: 'a', parent_id: 1, extra: { read: true } });
    expect(child.dehydrate({ omit: ['extra'] })).to.deep.equal({ Id: 2, Name: 'a', parent_id: 1 });
    expect(root.dehydrateWithRelations()).to.deep.equal({
      Id: 1,
      Name: 'root',
      parent_id: 0,
      Children: [{ Id: 2, Name: 'a', parent_id: 1, extra: { read: true }, Children: [] }],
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

  it('dehydrates a node with an instance override through its own method', () => {
    const root = new UowNode({ Id: 1, Name: 'root', parent_id: 0 });
    const a = new UowNode({ Id: 2, Name: 'a', parent_id: 1 });
    root.Children.push(a);
    Object.defineProperty(a, 'dehydrateWithRelations', {
      value: function (this: UowNode, ...args: [IDehydrateOptions?]) {
        return { ...UowNode.prototype.dehydrateWithRelations.apply(this, args), Marked: true };
      },
    });

    expect((root.dehydrateWithRelations() as unknown as INodeData).Children?.[0].Marked).to.equal(true);
  });

  it('refuses a relation cycle instead of looping', () => {
    const root = new UowNode({ Id: 1, Name: 'root', parent_id: 0 });
    const a = new UowNode({ Id: 2, Name: 'a', parent_id: 1 });
    root.Children.push(a);
    // what Children.populate() wires; a loop is synchronous, so mocha's timeout cannot stop it: fail on a repeated walk instead
    let reads = 0;
    Object.defineProperty(a.Parent, 'Value', {
      configurable: true,
      get: () => {
        if (++reads > 3) throw new Error('the cycle was walked again');
        return root;
      },
    });

    expect(() => root.dehydrateWithRelations()).to.throw(OrmException, 'UowNode.Parent leads back to UowNode');
  });

  it('dehydrates a model met twice, not in a cycle, at both places', () => {
    const root = new UowNode({ Id: 1, Name: 'root', parent_id: 0 });
    const a = new UowNode({ Id: 2, Name: 'a', parent_id: 1 });
    const b = new UowNode({ Id: 3, Name: 'b', parent_id: 1 });
    const shared = new UowNode({ Id: 4, Name: 'shared', parent_id: 2 });
    root.Children.push(a);
    root.Children.push(b);
    a.Children.push(shared);
    b.Children.push(shared);

    const data = root.dehydrateWithRelations() as unknown as INodeData;

    expect(data.Children?.map((c) => c.Children?.[0].Name)).to.deep.equal(['shared', 'shared']);
  });

  it('calls a registered dehydrator subclass for every nested model', () => {
    DI.register(StripName).as(StandardModelWithRelationsDehydrator);
    DI.uncache(StandardModelWithRelationsDehydrator);
    try {
      const root = new UowNode({ Id: 1, Name: 'root', parent_id: 0 });
      const a = new UowNode({ Id: 2, Name: 'a', parent_id: 1 });
      root.Children.push(a);
      a.Children.push(new UowNode({ Id: 3, Name: 'a1', parent_id: 2 }));

      expect(root.dehydrateWithRelations()).to.deep.equal({
        Id: 1,
        parent_id: 0,
        Children: [{ Id: 2, parent_id: 1, Children: [{ Id: 3, parent_id: 2, Children: [] }] }],
      });
    } finally {
      DI.unregister(StandardModelWithRelationsDehydrator, StripName);
      DI.uncache(StandardModelWithRelationsDehydrator);
    }
  });
});
