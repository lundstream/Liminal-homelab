/**
 * Compares package or kernel version strings the way `sort -V` roughly does:
 * runs of digits compare numerically, everything else lexically. Good enough to
 * order kernels such as "6.12.48+deb13-amd64" and "6.12.57+deb13-amd64".
 */
export function compareVersions(a: string, b: string): number {
  const pa = a.match(/\d+|[^\d]+/g) ?? [];
  const pb = b.match(/\d+|[^\d]+/g) ?? [];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d < 0 ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

export function newest(versions: string[]): string | null {
  return versions.length ? [...versions].sort(compareVersions).at(-1)! : null;
}
