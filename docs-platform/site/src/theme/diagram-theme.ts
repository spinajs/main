import type { RenderOptions } from 'mermaid-isomorphic';

/** Same values as in theme.css. Mermaid derives more colours from these at build time and cannot read CSS variables. */
export const DIAGRAM_COLORS = {
  light: { bg: '#ffffff', surface: '#f6f6f6', line: '#e2e2e2', text: '#0e0e0e', 'text-muted': '#525252', 'text-soft': '#6b6b6b', accent: '#1fd17a', 'note-bg': '#e9f8f0' },
  dark: { bg: '#0e0e0e', surface: '#171717', line: '#2a2a2a', text: '#ffffff', 'text-muted': '#9a9a9a', 'text-soft': '#878787', accent: '#1fd17a', 'note-bg': '#11241a' },
} as const;

export type DiagramTheme = keyof typeof DIAGRAM_COLORS;

export const DIAGRAM_CONFIG = { light: configFor('light'), dark: configFor('dark') };

function configFor(theme: DiagramTheme): NonNullable<RenderOptions['mermaidConfig']> {
  const colors = DIAGRAM_COLORS[theme];
  return {
    theme: 'base',
    // The build browser has no such variable and measures with Courier New, which has the letter width of JetBrains Mono.
    fontFamily: "var(--docs-font-mono, 'Courier New', monospace)",
    fontSize: 12,
    // Real size instead of shrinking to the column: the box scrolls.
    flowchart: { useMaxWidth: false, diagramPadding: 4, rankSpacing: 40 },
    state: { useMaxWidth: false },
    sequence: { useMaxWidth: false, wrap: true, height: 40, width: 160, wrapPadding: 5, actorMargin: 20, diagramMarginX: 4 },
    themeCSS: '.actor-line { stroke-width: 1px } .actor-line, .cluster rect { stroke-dasharray: 4 3 }',
    themeVariables: {
      darkMode: theme === 'dark',
      fontSize: '12px',
      background: colors.surface,
      textColor: colors['text-muted'],
      lineColor: colors['text-soft'],
      primaryColor: colors.bg,
      primaryTextColor: colors.text,
      primaryBorderColor: colors.line,
      secondaryColor: colors.surface,
      tertiaryColor: colors.surface,
      clusterBkg: 'transparent',
      clusterBorder: colors['text-soft'],
      titleColor: colors['text-soft'],
      edgeLabelBackground: colors.surface,
      actorLineColor: colors['text-soft'],
      signalColor: colors['text-soft'],
      signalTextColor: colors['text-muted'],
      activationBkgColor: colors.bg,
      activationBorderColor: colors['text-soft'],
      labelBoxBkgColor: colors.bg,
      labelBoxBorderColor: colors['text-soft'],
      labelTextColor: colors.text,
      loopTextColor: colors['text-muted'],
      noteBkgColor: colors['note-bg'],
      noteBorderColor: colors.accent,
      noteTextColor: colors.text,
    },
  };
}
