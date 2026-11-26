// The licence and where the source is (item 30). The GNU AGPL asks that people who use the
// program over a network can get its source; this line offers it on the sign-in and setup
// pages and in Settings. The link and the names come from the brand (docs/rebrand.md).
import { BRAND } from '../brand';

export function SourceNotice() {
  return (
    <p className="source-notice small muted">
      {BRAND.name}, copyright 2026 {BRAND.vendor}. Free software under the GNU Affero General Public License, version 3:{' '}
      <a href={BRAND.url} target="_blank" rel="noreferrer">source code</a>.
    </p>
  );
}
