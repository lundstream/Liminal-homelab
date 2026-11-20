// First-run guidance (item 18c) and the count of what has no ring (item 18a).
// The server works out each step from what exists; nothing is stored.
import { useState } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { ErrorNote } from './ui';
import { Link, navigate } from '../router';

export interface OnboardingStep {
  key: string;
  title: string;
  done: boolean;
  detail: string;
  link: string;
}

export interface OnboardingData {
  steps: OnboardingStep[];
  complete: boolean;
  next: OnboardingStep | null;
  noRing: { targets: number; containers: number; targetNames: string[] };
  dryRunCandidate: { id: string; name: string } | null;
}

const HIDE_KEY = 'liminal.nextSteps.hidden';
const readHidden = () => {
  try {
    return localStorage.getItem(HIDE_KEY) === '1';
  } catch {
    return false;
  }
};

/** Starts a dry run for one target and opens its job. */
function DryRunButton({ target, primary }: { target: { id: string; name: string }; primary?: boolean }) {
  const { busy, error, run } = useAction();
  const start = async () => {
    const res = await run(() => api.post<{ jobs: Array<{ jobId: string }> }>('/api/jobs', { type: 'patch', targetIds: [target.id], dryRun: true, when: 'now' }));
    if (res) navigate(`/jobs/${res.jobs[0].jobId}`);
  };
  return (
    <>
      <button className={primary ? 'primary small' : 'small'} onClick={start} disabled={busy}>Dry run {target.name} now</button>
      <ErrorNote error={error} />
    </>
  );
}

function StepAction({ step, data }: { step: OnboardingStep; data: OnboardingData }) {
  if (step.key === 'dry_run' && data.dryRunCandidate) return <DryRunButton target={data.dryRunCandidate} primary />;
  const label = step.key === 'rings' ? 'Assign rings' : step.key === 'dry_run' ? 'Open jobs' : 'Open targets';
  return <Link to={step.link} className="btn small primary">{label}</Link>;
}

/** The "no ring" line: shown whenever something has no ring, onboarding or not. */
export function NoRingNotice({ data }: { data: OnboardingData }) {
  const { targets, containers, targetNames } = data.noRing;
  if (!targets && !containers) return null;
  const parts = [targets ? `${targets} target${targets > 1 ? 's' : ''}` : '', containers ? `${containers} container${containers > 1 ? 's' : ''}` : ''].filter(Boolean);
  return (
    <div className="alert warn row between" style={{ gap: 12 }}>
      <span title={targetNames.join(', ')}>
        <strong>{parts.join(' and ')} without a ring.</strong> They are listed and checked but never patched automatically.
      </span>
      <Link to="/rings" className="btn small">Assign rings</Link>
    </div>
  );
}

/** The checklist card on the overview, until every step is done (or the owner hides it). */
export function NextStepsCard({ data }: { data: OnboardingData }) {
  const [hidden, setHidden] = useState(readHidden);
  if (data.complete || hidden) return null;
  const hide = () => {
    try {
      localStorage.setItem(HIDE_KEY, '1');
    } catch {
      // private window: hidden for this visit only
    }
    setHidden(true);
  };
  return (
    <div className="card pad section" aria-label="Next steps">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Next steps</h2>
        <button className="link small" onClick={hide}>Hide</button>
      </div>
      <ol className="steps" style={{ marginTop: 8 }}>
        {data.steps.map((s) => {
          const isNext = data.next?.key === s.key;
          return (
            <li key={s.key}>
              <div className="row between" style={{ gap: 12 }}>
                <span>
                  <span className="mono" style={{ display: 'inline-block', width: 16, color: s.done ? 'var(--ok)' : isNext ? 'var(--accent)' : 'var(--muted)' }}>{s.done ? '✓' : isNext ? '→' : '·'}</span>{' '}
                  <strong style={{ opacity: s.done ? 0.7 : 1 }}>{s.title}</strong>
                </span>
                {isNext && <StepAction step={s} data={data} />}
              </div>
              {!s.done && <div className="small muted" style={{ marginLeft: 20 }}>{s.detail}</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A short "what now" after a target passed its connection test. */
export function NextStepHint() {
  const data = useApi<OnboardingData>('/api/onboarding');
  const next = data.data?.next;
  if (!data.data || !next || next.key === 'target') return null;
  return (
    <div className="alert info row between" style={{ gap: 12 }}>
      <span><strong>Next step: {next.title}.</strong> {next.detail}</span>
      <StepAction step={next} data={data.data} />
    </div>
  );
}
