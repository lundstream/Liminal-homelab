// Item 44 (D-206): in the demo, every page says so, in the same words, and cannot be closed.
export interface DemoInfo {
  username: string;
  password: string;
}

let current: DemoInfo | null = null;

/** Set once from the sign-in state; null outside the demo. */
export function setDemo(info: DemoInfo | null) {
  current = info;
}

export function demoInfo(): DemoInfo | null {
  return current;
}

export function DemoBanner() {
  if (!current) return null;
  return (
    <div className="demo-banner" role="note">
      <strong>Demo.</strong> A pretend home with made-up machines: nothing here is real, and nothing real is reached or changed.
    </div>
  );
}
