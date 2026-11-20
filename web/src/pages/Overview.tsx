import { useMemo } from 'react';
import { useApi } from '../hooks';
import { InventoryTree } from '../components/InventoryTree';
import { ErrorNote } from '../components/ui';
import type { InventoryTreeData, StateSummary } from '../types';
import type { PageProps } from '../components/Shell';

export function OverviewPage(_props: PageProps) {
  const inv = useApi<InventoryTreeData>('/api/inventory', { refreshMs: 30_000 });
  const st = useApi<{ states: StateSummary[] }>('/api/state', { refreshMs: 30_000 });
  const states = useMemo(() => new Map((st.data?.states ?? []).map((s) => [s.targetId, s])), [st.data]);
  const reload = () => {
    inv.reload();
    st.reload();
  };
  return (
    <>
      <ErrorNote error={inv.error || st.error} />
      {inv.data && <InventoryTree data={inv.data} states={states} onChange={reload} />}
    </>
  );
}
