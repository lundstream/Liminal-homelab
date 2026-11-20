import { useApi } from '../hooks';
import { InventoryTree } from '../components/InventoryTree';
import { ErrorNote } from '../components/ui';
import type { InventoryTreeData } from '../types';
import type { PageProps } from '../components/Shell';

export function OverviewPage(_props: PageProps) {
  const inv = useApi<InventoryTreeData>('/api/inventory', { refreshMs: 30_000 });
  return (
    <>
      <ErrorNote error={inv.error} />
      {inv.data && <InventoryTree data={inv.data} onChange={inv.reload} />}
    </>
  );
}
