// The product name as users see it. The only place in the server where the
// visible name comes from; fed by brand.json at the repository root, which also
// feeds the web app (web/src/brand.ts) and the install scripts. See docs/rebrand.md.
import brandJson from '../../brand.json';

export interface Brand {
  /** Full product name, e.g. in page titles and email subjects. */
  name: string;
  /** Short name used in running text ("<shortName> connects out to targets"). */
  shortName: string;
  vendor: string;
  url: string;
}

export const BRAND: Brand = brandJson;
