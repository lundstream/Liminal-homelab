// Shared types of the log analysis module (item 13).

export type Trend = 'new' | 'increased' | 'unchanged' | 'stopped';

/** One normalised log pattern of one day: what the model sees instead of raw lines. */
export interface Pattern {
  /** Stable across days: a hash of source and pattern. */
  id: string;
  source: string;
  pattern: string;
  /** The worst level seen: critical, error or warning. */
  level: string;
  count: number;
  firstSeen: string | null;
  lastSeen: string | null;
  /** Up to two raw lines as they appeared. */
  examples: string[];
  /** "every 5 minutes", when the lines come at a regular interval. */
  interval: string | null;
  intervalSeconds: number | null;
  trend: Trend;
  /** Average count per day on the previous days it appeared (null when new). */
  previousAverage: number | null;
}

export interface Digest {
  targetId: string;
  targetName: string;
  targetKind: string;
  /** The local day the window ends on, YYYY-MM-DD. */
  day: string;
  collectedAt: string;
  since: string;
  until: string;
  /** Lines read before reduction. */
  lines: number;
  truncated: boolean;
  facts: Record<string, string | number | boolean | null>;
  patterns: Pattern[];
}

export type FindingLevel = 'high' | 'medium' | 'low';

export interface AiFinding {
  title: string;
  severity: FindingLevel;
  /** Pattern ids from the digest; every finding cites at least one. */
  patterns: string[];
  explanation: string;
  action: string;
  confidence: FindingLevel;
  /** Set when stored: the most notable trend of the cited patterns. */
  trend?: Trend;
}

export type BackendKind = 'ollama' | 'openai' | 'anthropic';

export type AnalysisState = 'queued' | 'done' | 'failed' | 'expired' | 'skipped';

export interface Analysis {
  targetId: string;
  day: string;
  state: AnalysisState;
  queuedAt: string;
  finishedAt: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  error: string | null;
  backend: { kind: BackendKind; model: string; url: string } | null;
  /** Placeholders that replaced names and addresses before sending (empty when not redacted). */
  redactions: Record<string, string>;
  /** As the model answered (with placeholders when redacted). */
  findings: AiFinding[];
  /** Findings dropped because they cited patterns that are not in the digest. */
  dropped: number;
  /** Patterns left out to fit the model's context. */
  omittedPatterns: number;
}

export interface Settings {
  /** Targets the daily collection runs for. Off by default. */
  targets: Record<string, boolean>;
  backend: {
    kind: BackendKind;
    model: string;
    /** Ollama: context size, sent as options.num_ctx. */
    contextSize: number;
    /** Anthropic: max_tokens of the answer. */
    maxTokens: number;
  };
  /** Replace user names, addresses, host and domain names before sending to a backend outside the network. */
  redact: boolean;
  /** Local time the daily collection starts, "HH:MM". */
  collectAt: string;
  /** Analysis only runs inside this daily window (local time); null = any time. */
  window: { start: string; end: string } | null;
  /** A queued analysis waits this many days for the backend, then expires. */
  queueDays: number;
  /** Keep raw lines this many days (0 = discard after reduction). */
  retainRawDays: number;
  /** Mail at once when the model rates a new finding high. */
  mailHighSeverity: boolean;
  windowsChannels: string[];
  maxLines: number;
  maxBytes: number;
}

export const DEFAULT_SETTINGS: Settings = {
  targets: {},
  backend: { kind: 'ollama', model: 'llama3.1:8b', contextSize: 16384, maxTokens: 16000 },
  redact: true,
  collectAt: '05:00',
  window: null,
  queueDays: 3,
  retainRawDays: 0,
  mailHighSeverity: false,
  windowsChannels: [
    'Microsoft-Windows-Windows Defender/Operational',
    'Microsoft-Windows-AppLocker/EXE and DLL',
    'Microsoft-Windows-WindowsUpdateClient/Operational',
    'Microsoft-Windows-TaskScheduler/Operational',
  ],
  maxLines: 20000,
  maxBytes: 8 * 1024 * 1024,
};

/** The default model per backend, offered when the owner switches backends. */
export const DEFAULT_MODELS: Record<BackendKind, string> = {
  ollama: 'llama3.1:8b',
  /** Whatever the endpoint serves (LM Studio, vLLM, a hosted service): the owner names it. */
  openai: '',
  anthropic: 'claude-opus-5-5',
};
