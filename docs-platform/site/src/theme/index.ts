import type { AstroUserConfig } from 'astro';
import { fontProviders } from 'astro/config';

export const SITE_TITLE = 'SpinaJS';

export const themeLogo = { dark: './src/assets/logo-dark.svg', light: './src/assets/logo-light.svg', alt: SITE_TITLE, replacesTitle: true };

export const themeCss = ['./src/theme/theme.css', './src/styles/mermaid.css', './src/styles/blocks.css'];

export const themeComponents = {
  Head: './src/components/overrides/Head.astro',
  ThemeProvider: './src/components/overrides/ThemeProvider.astro',
  ThemeSelect: './src/components/overrides/ThemeSelect.astro',
  PageFrame: './src/components/overrides/PageFrame.astro',
  Header: './src/components/overrides/Header.astro',
  Search: './src/components/overrides/Search.astro',
  MobileMenuToggle: './src/components/overrides/MobileMenuToggle.astro',
  MobileMenuFooter: './src/components/overrides/MobileMenuFooter.astro',
  PageTitle: './src/components/overrides/PageTitle.astro',
  PageSidebar: './src/components/overrides/PageSidebar.astro',
  MarkdownContent: './src/components/overrides/MarkdownContent.astro',
  Footer: './src/components/overrides/Footer.astro',
};

type LocalFonts = ReturnType<typeof fontProviders.local>;

const fonts = './src/assets/fonts';

// Unchanged files of `@fontsource/hanken-grotesk` and `@fontsource/jetbrains-mono` 5.3.1.
export const themeFonts = [
  {
    name: 'Hanken Grotesk',
    cssVariable: '--docs-font',
    provider: fontProviders.local(),
    fallbacks: ['sans-serif'],
    options: {
      variants: [
        { weight: 400, style: 'normal', src: [`${fonts}/hanken-grotesk-latin-400-normal.woff2`] },
        { weight: 500, style: 'normal', src: [`${fonts}/hanken-grotesk-latin-500-normal.woff2`] },
      ],
    },
  },
  {
    name: 'JetBrains Mono',
    cssVariable: '--docs-font-mono',
    provider: fontProviders.local(),
    // The files have no arrows and no box drawing. For those Astro's fallback is Courier New, which has the same letter width.
    fallbacks: ['monospace'],
    options: {
      variants: [
        { weight: 400, style: 'normal', src: [`${fonts}/jetbrains-mono-latin-400-normal.woff2`] },
        { weight: 500, style: 'normal', src: [`${fonts}/jetbrains-mono-latin-500-normal.woff2`] },
        // Polish letters in the code samples of util and intl.
        { weight: 400, style: 'normal', src: [`${fonts}/jetbrains-mono-latin-ext-400-normal.woff2`], unicodeRange: ['U+0100-024F'] },
      ],
    },
  },
] satisfies AstroUserConfig<never, never, [LocalFonts, LocalFonts]>['fonts'];
