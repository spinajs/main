import type { StarlightUserConfig } from '@astrojs/starlight/types';

/** Same values as `--docs-code-*` in theme.css. The highlighter computes contrast at build time and cannot read CSS variables. */
export const CODE_COLORS = {
  bg: '#171717',
  text: '#e8e8e8',
  muted: '#9a9a9a',
  soft: '#878787',
  accent: '#1fd17a',
  string: '#f5d49a',
} as const;

/** The sample on the product page: grey, and only the decorators have a colour. */
export const productSample = {
  name: 'product-sample',
  type: 'dark' as const,
  colors: { 'editor.background': CODE_COLORS.bg, 'editor.foreground': CODE_COLORS.muted },
  settings: [
    { settings: { foreground: CODE_COLORS.muted, background: CODE_COLORS.bg } },
    { scope: ['keyword', 'storage'], settings: { foreground: CODE_COLORS.soft } },
    { scope: ['punctuation.decorator', 'meta.decorator entity.name.function'], settings: { foreground: CODE_COLORS.accent } },
  ],
};

const MONO = 'var(--sl-font-mono)';

export const codeBlocks = {
  themes: [
    {
      name: 'docs-dark',
      type: 'dark',
      colors: { 'editor.background': CODE_COLORS.bg, 'editor.foreground': CODE_COLORS.text },
      settings: [
        { settings: { foreground: CODE_COLORS.text, background: CODE_COLORS.bg } },
        { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: CODE_COLORS.soft } },
        { scope: ['keyword', 'storage'], settings: { foreground: CODE_COLORS.muted } },
        { scope: ['string', 'constant.other.symbol'], settings: { foreground: CODE_COLORS.string } },
        // A decorator without parentheses keeps a plain name: its scope is the same as that of an argument, as in `@Inject(Foo)`.
        { scope: ['constant.numeric', 'punctuation.decorator', 'meta.decorator entity.name.function'], settings: { foreground: CODE_COLORS.accent } },
        {
          // Operators and arrows are keywords, and unquoted shell and YAML words are strings, in the grammars.
          scope: ['keyword.operator', 'storage.type.function.arrow', 'string.unquoted', 'meta.template.expression', 'support.type.property-name'],
          settings: { foreground: CODE_COLORS.text },
        },
        { scope: ['keyword.operator.new', 'keyword.operator.expression'], settings: { foreground: CODE_COLORS.muted } },
      ],
    },
  ],
  // The default of 5.5 changes the comment colour without a warning.
  minSyntaxHighlightingColorContrast: 4.5,
  // The design has no terminal window. markdown/code-bar.ts names the block that has no title.
  defaultProps: { frame: 'code' },
  shiki: { langAlias: { promql: 'text' } },
  styleOverrides: {
    borderRadius: 'var(--docs-radius)',
    borderWidth: '0',
    borderColor: 'var(--docs-code-line)',
    focusBorder: 'var(--docs-code-accent)',
    codeBackground: 'var(--docs-code-bg)',
    codeFontFamily: MONO,
    codeFontSize: 'var(--docs-code-size)',
    codeLineHeight: 'var(--docs-code-leading)',
    codePaddingBlock: 'var(--docs-code-pad-y)',
    codePaddingInline: 'var(--docs-code-pad-x)',
    uiFontFamily: MONO,
    uiFontSize: '0.75rem',
    uiLineHeight: '1.125rem',
    uiPaddingBlock: '0.6875rem',
    uiPaddingInline: '1.25rem',
    frames: {
      frameBoxShadowCssValue: 'none',
      editorBackground: 'var(--docs-code-bg)',
      editorTabBarBackground: 'var(--docs-code-bar)',
      editorActiveTabBackground: 'transparent',
      editorActiveTabForeground: 'var(--docs-code-text)',
      editorActiveTabIndicatorTopColor: 'transparent',
      editorActiveTabIndicatorBottomColor: 'transparent',
      inlineButtonForeground: 'var(--docs-code-muted)',
      tooltipSuccessBackground: 'var(--docs-code-bar)',
      tooltipSuccessForeground: 'var(--docs-code-text)',
    },
    textMarkers: {
      lineMarkerAccentWidth: '2px',
      inlineMarkerBorderRadius: 'var(--docs-radius)',
      markBackground: 'var(--docs-code-mark-bg)',
      markBorderColor: 'var(--docs-code-accent)',
      insBackground: 'var(--docs-code-add-bg)',
      insBorderColor: 'var(--docs-code-accent)',
      insDiffIndicatorColor: 'var(--docs-code-accent)',
      delBackground: 'var(--docs-code-del-bg)',
      delBorderColor: 'var(--docs-code-danger)',
      delDiffIndicatorColor: 'var(--docs-code-danger)',
    },
  },
} satisfies StarlightUserConfig['expressiveCode'];
