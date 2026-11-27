// Item 55: when a dangerous action needs the second factor again, the API client asks here; this dialog takes
// a code (or a recovery code), and the client sends the action again once it was accepted.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, onStepUp } from '../api';
import { ErrorNote, Modal } from './ui';

export function StepUpDialog() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const pending = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    onStepUp(() => {
      // Two actions at once share one dialog.
      pending.current ??= new Promise<boolean>((resolve) => {
        resolver.current = resolve;
        setCode('');
        setError(null);
        setOpen(true);
      });
      return pending.current;
    });
    return () => onStepUp(null);
  }, []);

  const finish = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    pending.current = null;
    setOpen(false);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/v1/auth/step-up', { code });
      finish(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;
  return (
    <Modal title="Confirm with your second factor" onClose={() => finish(false)} footer={
      <>
        <button type="button" onClick={() => finish(false)}>Cancel</button>
        <button type="button" className="primary" onClick={() => void submit()} disabled={busy || !code.trim()}>{busy ? 'Checking…' : 'Confirm'}</button>
      </>
    }>
      <form onSubmit={submit}>
        <p className="small" style={{ marginTop: 0 }}>
          This changes a connection, a secret, code that runs on your machines, the app itself or the second factor. Type the
          code your authenticator app shows now, or one of
          your recovery codes. It then counts for 5 minutes in this browser.
        </p>
        <ErrorNote error={error} />
        <div className="field">
          <label htmlFor="step-up-code">Code</label>
          <input id="step-up-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" autoFocus spellCheck={false} />
        </div>
      </form>
    </Modal>
  );
}
