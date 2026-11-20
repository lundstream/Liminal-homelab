# Visible product name for script output, read from brand.json at the repository
# root (docs/rebrand.md). Source this file; it sets BRAND_NAME, BRAND_SHORT,
# BRAND_VENDOR and BRAND_URL. Plain sed, so no jq is needed on a fresh Debian VM.
_brand_root="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../.." && pwd)"
BRAND_FILE="${BRAND_FILE:-$_brand_root/brand.json}"

brand_field() {
  sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$BRAND_FILE" | head -n 1
}

BRAND_NAME="$(brand_field name)"
BRAND_SHORT="$(brand_field shortName)"
BRAND_VENDOR="$(brand_field vendor)"
BRAND_URL="$(brand_field url)"
export BRAND_NAME BRAND_SHORT BRAND_VENDOR BRAND_URL
