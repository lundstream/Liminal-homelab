// The product name as users see it. The only place in the web app where the
// visible name comes from; fed by brand.json at the repository root, which also
// feeds the server (server/src/brand.ts). See docs/rebrand.md.
import brandJson from '../../brand.json';

export interface Brand {
  name: string;
  shortName: string;
  vendor: string;
  url: string;
}

export const BRAND: Brand = brandJson;
