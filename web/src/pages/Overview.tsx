import { useMemo } from 'react';
import { useApi } from '../hooks';
import { InventoryTree } from '../components/InventoryTree';
import { NextStepsCard, type OnboardingData } from '../components/NextSteps';
import { NotYetAvailable, StatusSummary, type StatusData } from '../components/StatusSummary';
import { ErrorNote } from '../components/ui';
import type { InventoryTreeData, StateSummary } from '../types';
import type { PageProps } from '../components/Shell';

// Status first (item 11): the verdict and what needs attention, then first-run
// guidance while it applies, then the inventory tree with state per target.
export function OverviewPage(_props: PageProps) {
  const status = useApi<{ status: StatusData }>('/api/v1/status', { refreshMs: 30_000 });
  const inv = useApi<InventoryTreeData>('/api/v1/inventory', { refreshMs: 30_000 });
  const st = useApi<{ states: StateSummary[] }>('/api/v1/state', { refreshMs: 30_000 });
  const onb = useApi<OnboardingData>('/api/v1/onboarding', { refreshMs: 60_000 });
  const states = useMemo(() => new Map((st.data?.states ?? []).map((s) => [s.targetId, s])), [st.data]);
  const reload = () => {
    status.reload();
    inv.reload();
    st.reload();
    onb.reload();
  };
  return (
    <>
      <ErrorNote error={status.error || inv.error || st.error || onb.error} />
      {status.data && <StatusSummary data={status.data.status} />}
      {onb.data && <NextStepsCard data={onb.data} />}
      {inv.data && <InventoryTree data={inv.data} states={states} onChange={reload} />}
      <NotYetAvailable />
    </>
  );
}
