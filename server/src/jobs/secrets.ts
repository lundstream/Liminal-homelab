// Secret parameter values of a job (item 16.2). They are sealed in the job's params
// (context "job:<id>:secret:<name>") and opened only by the step that hands them to
// the target. While a job runs, its open values are kept here so every log line,
// step error and summary written for that job has them replaced; mail and the text
// export open them again and replace them too. Pattern redaction (redactSecrets)
// still runs as well.
import type { AppContext } from '../context';

const live = new Map<string, string[]>();
export const SECRET_MARK = '[secret]';

/** Values to hide in a job's text from now on (longest first, so a value inside another goes too). */
export function useJobSecrets(jobId: string, values: string[]) {
  const all = new Set([...(live.get(jobId) ?? []), ...values.filter((v) => v && v.length >= 4)]);
  live.set(jobId, [...all].sort((a, b) => b.length - a.length));
}

export function forgetJobSecrets(jobId: string) {
  live.delete(jobId);
}

export function redactValues(text: string, values: string[]): string {
  let out = text;
  for (const v of values) if (v && v.length >= 4 && out.includes(v)) out = out.split(v).join(SECRET_MARK);
  return out;
}

/** The job's text with its open secret values replaced. */
export function redactJob(jobId: string | null | undefined, text: string): string {
  const values = jobId ? live.get(jobId) : undefined;
  return values?.length ? redactValues(text, values) : text;
}

/** Opens a job's sealed secret values (for the step that needs them, mail and export). */
export function openJobSecrets(ctx: Pick<AppContext, 'box'>, job: { id: string; params: Record<string, unknown> }): Record<string, string> {
  const sealed = (job.params.secrets ?? {}) as Record<string, string>;
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(sealed)) {
    try {
      out[name] = ctx.box.open(value, `job:${job.id}:secret:${name}`);
    } catch {
      // A value that cannot be opened is not used; the step says so.
    }
  }
  return out;
}
