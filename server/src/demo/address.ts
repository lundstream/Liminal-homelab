// Item 57: the key the public demo's limits count by, shared by the app (demo/public.ts) and the edge
// (demo/edge.ts). Node built-ins only, so the edge's bundle carries nothing of the app.
import net from 'node:net';

/** An IPv4 address as it is (also written as ::ffff:a.b.c.d), any other text as it is. */
export function plainAddress(a: string | undefined | null): string {
  const s = String(a ?? '').trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  return mapped ? mapped[1] : s;
}

/**
 * An IPv4 address as it is, an IPv6 address by its /64: one home or one server usually gets a whole
 * /64, and could otherwise take a new address for every request.
 */
export function addressKey(ip: string): string {
  const a = plainAddress(ip);
  if (!net.isIPv6(a)) return a;
  const bare = a.toLowerCase().split('%')[0];
  const [head, tail = ''] = bare.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = bare.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
