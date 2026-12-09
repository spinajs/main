export const SITE_TITLE = 'SpinaJS';

export const themeLogo = { src: './src/assets/logo.svg', alt: SITE_TITLE };

export const themeCss = ['./src/theme/theme.css', './src/styles/content.css', './src/styles/mermaid.css', './src/styles/blocks.css'];

export const themeComponents = {
  PageTitle: './src/components/overrides/PageTitle.astro',
  MarkdownContent: './src/components/overrides/MarkdownContent.astro',
  Footer: './src/components/overrides/Footer.astro',
};
