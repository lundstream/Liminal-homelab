// Thin client for the Liminal API. Mutating requests carry the X-Liminal header
// the server requires, and a 401 anywhere sends the UI back to the login page.
export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

let unauthorizedHandler: (() => void) | null = null;
export function onUnauthorized(fn: () => void) {
  unauthorizedHandler = fn;
}

/** What the server answers when a dangerous action needs the second factor again (item 55). */
export const STEP_UP_REQUIRED = 'step_up_required';
let stepUpHandler: (() => Promise<boolean>) | null = null;
/** Item 55: asks for a code (components/StepUp.tsx); resolves true once one was accepted. */
export function onStepUp(fn: (() => Promise<boolean>) | null) {
  stepUpHandler = fn;
}

async function request<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['X-Liminal'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    // Item 55: the action needs a code again; ask for it once, then send the same request again.
    if (res.status === 403 && (data as { code?: string } | null)?.code === STEP_UP_REQUIRED && stepUpHandler && !retried) {
      if (await stepUpHandler()) return request<T>(method, path, body, true);
      throw new ApiError(403, 'Not done: this needs a code from your authenticator app.');
    }
    if (res.status === 401 && !path.startsWith('/api/v1/auth/')) unauthorizedHandler?.();
    const msg = (data as { error?: string } | null)?.error ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, msg, (data as { details?: unknown } | null)?.details);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  put: <T>(path: string, body: unknown = {}) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown = {}) => request<T>('PATCH', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
  /** A plain-text resource (a job log as text). */
  text: async (path: string): Promise<string> => {
    const res = await fetch(path, { credentials: 'same-origin' });
    if (res.status === 401) unauthorizedHandler?.();
    if (!res.ok) throw new ApiError(res.status, `Request failed (${res.status})`);
    return res.text();
  },
};
