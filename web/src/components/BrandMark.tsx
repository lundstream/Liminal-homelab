// The product's mark (item 31), from the brand (BRAND.markUrl, docs/rebrand.md). Drawn as a CSS
// mask so it takes the theme's --mark colour: moonlight at night, ink in the morning.
import type { CSSProperties } from 'react';
import { BRAND } from '../brand';

export function BrandMark() {
  return <span className="brand-mark" aria-hidden="true" style={{ '--mark-url': `url("${BRAND.markUrl}")` } as CSSProperties} />;
}
