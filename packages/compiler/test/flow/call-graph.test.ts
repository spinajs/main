import { expect } from 'chai';
import ts from 'typescript';
import { CallGraph } from '../../src/flow/call-graph.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('flow: CallGraph', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/authz-flow/tsconfig.json');
  const graph = new CallGraph(loaded.program, loaded.sourceFiles);

  /** Every call inside `Class.method` (or a top-level function), outermost first. */
  function callsIn(owner: string): ts.CallExpression[] {
    const out: ts.CallExpression[] = [];
    for (const file of loaded.sourceFiles) {
      const visit = (node: ts.Node, inside: boolean): void => {
        const here = inside || ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && graph.nameOf(node) === owner);
        if (here && ts.isCallExpression(node)) out.push(node);
        ts.forEachChild(node, (n) => visit(n, here));
      };
      visit(file, false);
    }
    return out;
  }

  /** The calls of `owner` the graph follows or gives up on: callee text, targets, opaque. */
  function followed(owner: string): Array<[string, string[], boolean]> {
    const rows = callsIn(owner).map((c): [string, string[], boolean] => {
      const r = graph.resolve(c);
      return [c.expression.getText(), r.targets.map((t) => `${graph.nameOf(t.fn)}:${t.via}`), r.opaque];
    });
    return rows.filter(([, targets, opaque]) => targets.length > 0 || opaque);
  }

  const external = (owner: string): string[] =>
    callsIn(owner)
      .filter((c) => graph.resolve(c).external)
      .map((c) => c.expression.getText());

  it('the fixture type-checks', () => {
    const errors = ts.getPreEmitDiagnostics(loaded.program).filter((d) => d.category === ts.DiagnosticCategory.Error);
    expect(errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).to.deep.equal([]);
  });

  it('follows an injected service and a private helper', () => {
    expect(followed('InvoicesController.overdue')).to.deep.equal([['this.Invoices.overdue', ['InvoiceService.overdue:injected'], false]]);
    expect(followed('InvoiceService.overdue')).to.deep.equal([['this.withAge', ['InvoiceService.withAge:direct'], false]]);
  });

  it('resolves an abstract token declared in another file to the class registered for it', () => {
    expect(followed('InvoiceService.stored')).to.deep.equal([['this.Store.open', ['DbInvoiceStore.open:injected'], false]]);
  });

  it('resolves an interface imported as a type to the class that implements it', () => {
    expect(followed('report')).to.deep.equal([['reader.byStatus', ['SqlInvoiceReader.byStatus:implementation'], false]]);
  });

  it('resolves DI.resolve(T).method() through T', () => {
    expect(followed('resolvedOverdue')).to.deep.equal([['DI.resolve(InvoiceService).overdue', ['InvoiceService.overdue:resolve'], false]]);
  });

  it('adds the override a subclass declares', () => {
    expect(followed('InvoicesController.reports')).to.deep.equal([['this.Reports.rows', ['ReportService.rows:injected', 'LegacyReportService.rows:injected'], false]]);
  });

  it('a callback parameter is opaque, a call into a dependency external, a language built-in neither', () => {
    expect(followed('InvoiceService.each')).to.deep.equal([['visit', [], true]]);
    expect(external('resolvedOverdue')).to.deep.equal(['DI.resolve']);
    expect(external('InvoiceService.both')).to.deep.equal(['Invoice.where', "Invoice.where('Status', 'paid').accessible", 'Invoice.where']);
    expect(graph.resolve(callsIn('InvoiceService.both')[0])).to.deep.equal({ targets: [], opaque: false, external: false });
  });

  it('a call on a receiver cast to any is resolved through the value the cast wraps', () => {
    expect(followed('Vocabulary.untypedFirst')).to.deep.equal([]);
    expect(external('Vocabulary.untypedFirst')).to.include('(q as any).first');
  });

  it('names the program function an argument refers to', () => {
    const [, map] = callsIn('InvoiceService.sweep');
    expect(graph.referenced(map.arguments[0]).map((t) => `${graph.nameOf(t.fn)}:${t.via}`)).to.deep.equal(['InvoiceService.remove:reference']);
    expect(graph.referenced(callsIn('resolvedOverdue')[1].arguments[0])).to.deep.equal([]);
  });

  it('a function value handed on is opaque when the program does not determine it, and the receiver of f.call is handed too', () => {
    const [, map] = callsIn('GapService.visitAll');
    expect(graph.handed(map.arguments[0])).to.deep.equal({ targets: [], opaque: true, external: false });
    const [call] = callsIn('GapService.bound');
    expect(graph.handedTo(call).map((e) => e.getText())).to.deep.equal(['this.remove', 'this', 'id']);
    expect(graph.handed(graph.handedTo(call)[0]).targets.map((t) => `${graph.nameOf(t.fn)}:${t.via}`)).to.deep.equal(['GapService.remove:reference']);
    expect(graph.handed(callsIn('resolvedOverdue')[1].arguments[0])).to.deep.equal({ targets: [], opaque: false, external: false });
  });

  it('follows every member of a union callee, also where the checker merged the operands of a choice into one type', () => {
    const both = ['MemoryStore.list:direct', 'TableStore.list:direct'];
    expect(followed('ChoiceShapes.picked')).to.deep.equal([['store.list', both, false]]);
    expect(followed('ChoiceShapes.inline')).to.deep.equal([['(cached ? new MemoryStore() : new TableStore()).list', both, false]]);
    expect(followed('ChoiceShapes.typed')).to.deep.equal([['store.list', both, false]]);
    expect(followed('ChoiceShapes.keyed')).to.deep.equal([['this[key]', ['ChoiceShapes.first:direct', 'ChoiceShapes.second:direct'], false]]);
    expect(followed('ChoiceShapes.chosen')).to.deep.equal([['list', ['listOpen:direct', 'listAll:direct'], false]]);
  });

  it('keeps only the operands of a choice that the receiver may still hold after narrowing', () => {
    expect(followed('NarrowedShapes.narrowed')).to.deep.equal([['s.run', ['Wide.run:direct'], false]]);
  });

  it('takes the right operand of && as the receiver, never the left', () => {
    expect(followed('NarrowedShapes.guarded')).to.deep.equal([['s?.run', ['Narrow.run:direct'], false]]);
  });

  it('resolves an interface a base class implements to the subclasses too', () => {
    expect(followed('viaBase')).to.deep.equal([['lister.list', ['BaseLister.list:implementation', 'LeafLister.list:implementation'], false]]);
    expect(followed('viaAbstractBase')).to.deep.equal([['counter.count', ['CounterBase.count:implementation'], false]]);
  });

  it('finds the getter that implements an interface property or an abstract property', () => {
    const reads = (owner: string): string[][] => {
      const out: string[][] = [];
      for (const file of loaded.sourceFiles) {
        const visit = (node: ts.Node, inside: boolean): void => {
          const here = inside || ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && graph.nameOf(node) === owner);
          if (here && ts.isPropertyAccessExpression(node)) out.push(graph.getter(node).map((t) => `${graph.nameOf(t.fn)}:${t.via}`));
          ts.forEachChild(node, (n) => visit(n, here));
        };
        visit(file, false);
      }
      return out;
    };
    expect(reads('readPosition')).to.deep.equal([['TableCursor.position:implementation']]);
    expect(reads('Paged.next')).to.deep.equal([['FirstPage.page:implementation']]);
  });

  it('an optional callback handed on is opaque', () => {
    const [call] = callsIn('maybeLater');
    expect(graph.handed(call.arguments[0])).to.deep.equal({ targets: [], opaque: true, external: false });
  });

  it('follows this.method() in a static method to the static override of a subclass', () => {
    expect(followed('Maker.run')).to.deep.equal([['this.make', ['Maker.make:direct', 'SubMaker.make:implementation'], false]]);
  });
});

describe('flow: CallGraph order', () => {
  it('orders the targets of a union callee by file name, the same for every locale', () => {
    const sources = new Map([
      ['a.ts', 'export class Lower { public run(): void {} }'],
      ['Z.ts', 'export class Upper { public run(): string { return ""; } }'],
      ['main.ts', 'import { Lower } from "./a.js"; import { Upper } from "./Z.js"; export const go = (job: Lower | Upper): unknown => job.run();'],
    ]);
    const options: ts.CompilerOptions = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, noLib: true };
    const host: ts.CompilerHost = {
      ...ts.createCompilerHost(options),
      getCurrentDirectory: () => '/',
      fileExists: (file) => sources.has(file.slice(1)),
      readFile: (file) => sources.get(file.slice(1)),
      getSourceFile: (file, version) => (sources.has(file.slice(1)) ? ts.createSourceFile(file, sources.get(file.slice(1))!, version, true) : undefined),
    };
    const program = ts.createProgram(['/main.ts'], options, host);
    const graph = new CallGraph(program, program.getSourceFiles());
    const go = (program.getSourceFile('/main.ts')!.statements[2] as ts.VariableStatement).declarationList.declarations[0].initializer as ts.ArrowFunction;
    expect(graph.resolve(go.body as ts.CallExpression).targets.map((t) => graph.nameOf(t.fn))).to.deep.equal(['Upper.run', 'Lower.run']);
  });
});
