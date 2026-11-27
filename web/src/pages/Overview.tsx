import { useMemo } from 'react';
import { useApi } from '../hooks';
import { InventoryTree, type GuestBackupView } from '../components/InventoryTree';
import { NextStepsCard, type OnboardingData } from '../components/NextSteps';
import { NotYetAvailable, StatusSummary, type StatusData } from '../components/StatusSummary';
import { ErrorNote } from '../components/ui';
import { ActivityStrip, ModuleCards, type ActivityData, type OverviewCardView } from '../components/Activity';
import { SelfStateCard } from '../components/SelfState';
import { LastNightCard } from '../components/LastNight';
import type { InventoryTreeData, StateSummary } from '../types';
import type { PageProps } from '../components/Shell';

// Status first (item 11): the verdict and what needs attention, then first-run
// guidance while it applies, then what happened in the last two weeks and the
// cards of modules that are on (item 22), then the inventory tree.
export function OverviewPage(_props: PageProps) {
  const status = useApi<{ status: StatusData }>('/api/v1/status', { refreshMs: 30_000 });
  const inv = useApi<InventoryTreeData>('/api/v1/inventory', { refreshMs: 30_000 });
  const st = useApi<{ states: StateSummary[] }>('/api/v1/state', { refreshMs: 30_000 });
  const onb = useApi<OnboardingData>('/api/v1/onboarding', { refreshMs: 60_000 });
  const act = useApi<{ activity: ActivityData }>('/api/v1/activity?days=14', { refreshMs: 60_000 });
  const cards = useApi<{ cards: OverviewCardView[] }>('/api/v1/overview/cards', { refreshMs: 60_000 });
  // Item 39: each guest's newest backup, when a backup server is set.
  const bk = useApi<{ config: unknown; groupsAt: string | null; guests: Array<GuestBackupView & { itemId: string }> }>('/api/v1/backups', { refreshMs: 300_000 });
  const backups = useMemo(() => (bk.data?.config && bk.data.groupsAt ? new Map(bk.data.guests.map((g) => [g.itemId, g])) : null), [bk.data]);
  const states = useMemo(() => new Map((st.data?.states ?? []).map((s) => [s.targetId, s])), [st.data]);
  const reload = () => {
    status.reload();
    inv.reload();
    st.reload();
    onb.reload();
    act.reload();
  };
  return (
    <>
      <ErrorNote error={status.error || inv.error || st.error || onb.error || act.error || cards.error} />
      {status.data && <StatusSummary data={status.data.status} />}
      {/* Item 54: what happened since the evening before, in sentences made from the job history. */}
      <LastNightCard />
      {onb.data && <NextStepsCard data={onb.data} />}
      {act.data && <ActivityStrip data={act.data.activity} />}
      {cards.data && <ModuleCards cards={cards.data.cards} />}
      <SelfStateCard />
      {inv.data && <InventoryTree data={inv.data} states={states} backups={backups} onChange={reload} />}
      <NotYetAvailable />
    </>
  );
}
