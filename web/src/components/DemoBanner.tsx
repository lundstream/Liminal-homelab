// Item 44 (D-206): in the demo, every page says so, in the same words, and cannot be closed.
// Item 57: the public demo's label also says that visitors share it and when it starts again.
import { useEffect, useState } from 'react';

export interface DemoInfo {
  username: string;
  password: string;
  /** Item 57: set only in the public demo. */
  public?: { resetMinutes: number; resetsAt: string | null };
}

let current: DemoInfo | null = null;

/** Set once from the sign-in state; null outside the demo. */
export function setDemo(info: DemoInfo | null) {
  current = info;
}

export function demoInfo(): DemoInfo | null {
  return current;
}

function every(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? 'every hour' : `every ${minutes / 60} hours`;
  return `every ${minutes} minutes`;
}

/** "at 14:40 (in 37 minutes)", in the browser's own time; it counts down while the page is open. */
function ResetWhen({ resetsAt, resetMinutes }: { resetsAt: string | null; resetMinutes: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(t);
  }, []);
  const at = resetsAt ? new Date(resetsAt) : null;
  if (!at || Number.isNaN(at.getTime())) return <>{every(resetMinutes)}</>;
  const left = Math.max(0, Math.ceil((at.getTime() - now) / 60_000));
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return <>at <time dateTime={at.toISOString()}>{time}</time> ({left <= 1 ? 'in a minute or less' : `in ${left} minutes`}), and {every(resetMinutes)}</>;
}

export function DemoBanner() {
  if (!current) return null;
  if (current.public) {
    return (
      <div className="demo-banner" role="note">
        <strong>Public demo.</strong> A pretend home shared by everyone who visits: what you do here is seen by other visitors until it starts again from the beginning <ResetWhen {...current.public} />. Nothing here is real.
      </div>
    );
  }
  return (
    <div className="demo-banner" role="note">
      <strong>Demo.</strong> A pretend home with made-up machines: nothing here is real, and nothing real is reached or changed.
    </div>
  );
}
