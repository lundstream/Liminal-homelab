# Log analysis

An optional module, off by default. Once a day it reads the warnings and errors of
the machines you choose, reduces them to patterns, and asks a language model of
your choice which of them deserve your attention. The answers become findings on
the Findings page, a daily view per machine, a section in the weekly mail and,
if you want, an immediate mail for the serious ones. The model's answer is text
for you to read: it gets no tools, and nothing it writes is executed.

## Switch it on

1. **Settings, Modules, Log analysis, Switch on.** The page lists what the module
   may do. It applies when the app starts again: *Restart now* in production.
2. **Settings, Language model**: choose the backend, its address and the model, *Save*,
   *Test the model*. This is the app's one language model (item 33): every module that
   uses one (this module, the reports) uses it, and the key is kept by the app. The
   **Logs** page names it and has *Test it with this module's request*.
3. **Machines**: switch on the machines to watch. *Collect now* runs one
   collection and analysis at once so you can see the result.

## Backends

| Backend | Address | Notes |
| --- | --- | --- |
| Ollama | `http://<server>:11434` | The native API (`/api/chat`), with the context size (`num_ctx`) and `think: false` sent on every request. The OpenAI-compatible endpoint of Ollama is not used: it ignores the context size. Set the context size to what your model and memory allow; the digest is trimmed to fit, most important patterns first. |
| OpenAI-compatible | e.g. `http://<server>:8000/v1` | vLLM, LM Studio, llama.cpp server, or a hosted service. Name the model the endpoint serves; a key is optional. |
| Anthropic | `https://api.anthropic.com` | The Messages API with your API key. Default model `claude-opus-5-5`, with Anthropic's refusal fallbacks turned on for the models that support them. |

The key (OpenAI-compatible, Anthropic) is encrypted with the app's secret key. The
core adds it to each request; the module itself never sees it.

### Tokens used (item 35)

Every call to the model, from any module or the *Test the model* button, is recorded with the
tokens its server reported: Ollama's `prompt_eval_count` and `eval_count`, an OpenAI-compatible
endpoint's `usage.prompt_tokens` and `usage.completion_tokens`, Anthropic's `usage.input_tokens`
(plus any cache reads and writes, which it counts apart) and `usage.output_tokens`. With them: the
time, the model, whether the address is on your own network, what the call was for
(`reports.report`, `log-analysis.analysis`, `settings.test`), the outcome and how long it took.
What was sent and what came back are never stored. A call that got no answer is counted with no
tokens. Settings, Language model, *Tokens used* shows the totals on your own network and outside it,
per model and purpose, and the last 20 calls.

Ollama's `prompt_eval_count` is the whole prompt, also the part it kept in its cache from an earlier
request (checked on the lab: 1 744 reported, while its server log shows 207 computed). Its server log
(`prompt eval time = ... / N tokens`) counts only what it computed.

A local model server is not always on. When the backend does not answer, the
analysis waits in a queue and runs when it answers again, for up to the number of
days you set (default 3); after that it expires. An optional time window (for
example 22:00 to 06:00) limits when analyses run.

## What is collected

Read-only, once a day at the time you set (default 05:00, server time), covering
the last 24 hours, bounded to 20,000 lines and 8 MB per machine:

| Machine | What |
| --- | --- |
| Linux, Proxmox node | The journal at warning and above (kernel messages included), failed systemd units, uptime. |
| Proxmox node | Also every task that ended with an error (from the API, so even without the node's SSH key). |
| Windows | System and Application at Critical, Error and Warning, plus the channels you list (by default Windows Defender, AppLocker, Windows Update and Task Scheduler), and uptime. |
| Docker host | Lines of each container's log that look like warnings or errors (container logs have no levels), restart counts and non-zero exit codes. |

## What is sent

Not the raw logs. Each line becomes a **pattern**: timestamps, ids, addresses and
counters are replaced (`<n>`, `<ip>`, `<hex>`), and identical patterns are grouped
with their count, first and last time and two example lines. Regular intervals
are noticed ("every 30 minutes"), and each pattern is compared with the previous
days: **new**, **increased**, **unchanged** or **stopped**. The model receives that
digest and a few facts about the machine (system, uptime, pending updates). Only
the digest is kept (90 days); raw lines are discarded unless you keep them for a
few days.

The instructions to the model and the digest are kept apart, and the model is told
to treat the digest as data only: anyone who can write to a machine's logs controls
part of that text.

**Privacy.** The Logs page says which address receives the data and whether it is
on your network. For a backend outside your network, redaction (on by default)
replaces user names, IP addresses, host and domain names with placeholders such as
`<HOST-1>` before sending; the same value always gets the same placeholder, and the
answers are shown to you with the real values put back.

## Findings

The model must answer in a fixed JSON shape: findings with a title, a severity
(high, medium, low), the patterns they are based on, an explanation, a suggested
action and a confidence. An answer that is not valid JSON is asked for once more;
a finding that cites a pattern that is not in the digest is dropped.

Findings appear on the Findings page next to the vulnerability findings, with the
same **Acknowledge** (a reason, optionally a review date). An acknowledged finding
stays quiet while its pattern stays the same; when the pattern grows (more than
twice its usual daily count) it is reopened. A finding whose pattern no longer
comes back is resolved.

- **Weekly mail**: a section with new and increased findings, not the acknowledged ones.
- **Immediate mail** (optional): when the model rates a new or reopened finding high.
- **Overview**: high findings from the logs count as something that needs attention.

## Troubleshooting

| On the Logs page | Meaning |
| --- | --- |
| *queued*, "Waiting for the model backend" | The backend did not answer; it is tried again every 5 minutes. |
| *expired* | It did not answer within the set number of days. |
| *failed*, "not JSON" | The model answered twice without the required JSON. A larger or instruction-tuned model usually fixes it. |
| *failed*, "declined" | The Anthropic model declined the request. |
| *skipped* | Nothing at warning level or above in those 24 hours. |
| journal: "no journal files" | systemd-journald does not run on that machine (common in containers). |
| Windows: "not readable: ..." | That event channel does not exist or the account cannot read it. |

*Test the backend* shows the backend's own error (wrong address, unknown model,
rejected key).
