// Pinned SSH host keys and TLS fingerprints (trust on first use, confirmed by
// the owner). Public data: no secrets live here.
import { and, eq } from 'drizzle-orm';
import type { AppContext } from '../context';
import { trustedIdentities } from '../db/schema';
import type { KnownIdentities } from '../providers/types';
import { idKey } from '../lib/idkey';
import { audit } from '../lib/audit';

export async function loadKnown(ctx: Pick<AppContext, 'db'>): Promise<KnownIdentities> {
  const rows = await ctx.db.select().from(trustedIdentities);
  const known: KnownIdentities = { ssh: {}, tls: {} };
  for (const r of rows) known[r.kind][idKey(r.host, r.port)] = r.fingerprint;
  return known;
}

export async function trustIdentity(
  ctx: AppContext,
  userId: string,
  input: { kind: 'ssh' | 'tls'; host: string; port: number; fingerprint: string },
) {
  const host = input.host.trim().toLowerCase();
  const [existing] = await ctx.db.select().from(trustedIdentities)
    .where(and(eq(trustedIdentities.kind, input.kind), eq(trustedIdentities.host, host), eq(trustedIdentities.port, input.port)));
  if (existing) {
    await ctx.db.update(trustedIdentities)
      .set({ fingerprint: input.fingerprint, trustedBy: userId, trustedAt: ctx.clock.now() })
      .where(eq(trustedIdentities.id, existing.id));
  } else {
    await ctx.db.insert(trustedIdentities).values({ kind: input.kind, host, port: input.port, fingerprint: input.fingerprint, trustedBy: userId });
  }
  await audit(ctx, {
    userId,
    action: existing ? 'trust.replace' : 'trust.add',
    subjectType: 'identity',
    subjectId: `${input.kind}:${host}:${input.port}`,
    details: { fingerprint: input.fingerprint, previous: existing?.fingerprint ?? null },
  });
}
