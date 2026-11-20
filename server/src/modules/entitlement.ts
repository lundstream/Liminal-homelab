// The one place that answers "may this installation use module X" (item 15).
// Today the answer is always yes. Nothing else checks entitlement, and no check,
// now or later, contacts anything outside the installation (decisions D-108).
export function mayUse(_moduleId: string): boolean {
  return true;
}
