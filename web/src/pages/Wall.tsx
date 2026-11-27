// The wall view (item 37): the Status page for a screen on the wall. Item 40's sections come with the
// machines; item 41's portals are added below them only when the owner turned that on (Portals page).
import { useApi } from '../hooks';
import { WallPage } from './Status';
import { grouped, PortalLink, type Portal } from './Portals';

function WallPortals() {
  const d = useApi<{ portals: Portal[]; wall: boolean }>('/api/v1/portals', { refreshMs: 300_000 });
  if (!d.data?.wall || !d.data.portals.length) return null;
  return (
    <section aria-label="Portals">
      <h2 className="wall-h2">Portals</h2>
      <div className="wall-portals">
        {grouped(d.data.portals).map(([g, list]) => (
          <div key={g}>
            <h3>{g}</h3>
            <ul>{list.map((p) => <li key={p.id}><PortalLink p={p} /></li>)}</ul>
          </div>
        ))}
      </div>
    </section>
  );
}

export function WallView() {
  return <WallPage extra={<WallPortals />} />;
}
