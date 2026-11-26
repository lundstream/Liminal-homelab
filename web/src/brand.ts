// The product name as users see it. The only place in the web app where the
// visible name comes from; fed by brand.json at the repository root, which also
// feeds the server (server/src/brand.ts). See docs/rebrand.md.
// The mark and the favicon are files named in brand.json; vite.config.ts serves them
// under /brand/<file name>, so the app refers to them only through BRAND.markUrl.
import brandJson from '../../brand.json';

export interface Brand {
  name: string;
  shortName: string;
  vendor: string;
  url: string;
  /** The mark (a one-colour SVG, drawn in the theme's --mark colour). */
  markUrl: string;
  themeColorLight: string;
  themeColorDark: string;
}

const fileName = (p: string) => p.split('/').pop() ?? p;

export const BRAND: Brand = {
  name: brandJson.name,
  shortName: brandJson.shortName,
  vendor: brandJson.vendor,
  url: brandJson.url,
  markUrl: `/brand/${fileName(brandJson.mark)}`,
  themeColorLight: brandJson.themeColorLight,
  themeColorDark: brandJson.themeColorDark,
};
