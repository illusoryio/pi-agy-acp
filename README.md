# pi-agy-acp

[![CI](https://github.com/fdkevin0/pi-agy-acp/actions/workflows/ci.yml/badge.svg)](https://github.com/fdkevin0/pi-agy-acp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/pi-agy-acp)](https://www.npmjs.com/package/pi-agy-acp)

Ask Google Antigravity for advice or an independent verification from Pi. The
`agy_consult` tool runs the official, locally installed `agy` CLI headless and
read-only, and returns its answer, plus a verdict object in `verify` mode.

The `antigravity-acp` model provider from earlier versions no longer registers
by default; see [Antigravity terms](#antigravity-terms).

## Prerequisites

- Node.js >= 22.19.0.
- Pi (`@earendil-works/pi-coding-agent`) 1.5.x.
- The official `agy` CLI >= 1.5.18, signed in with your Google account.
  Run `agy` (or `agy acp --login` in headless/SSH terminals) to complete sign-in
  before using the extension.

## Install

Install from GitHub (recommended) or npm:

```sh
pi install git:github.com/fdkevin0/pi-agy-acp
# Or:
pi install npm:pi-agy-acp
```

Add `-l` to install only for the current project (`.pi/settings.json`). To try,
update, or remove the extension:

```sh
pi -e git:github.com/fdkevin0/pi-agy-acp
pi update --extensions
pi remove git:github.com/fdkevin0/pi-agy-acp
```

For npm, remove `npm:pi-agy-acp` instead. Add `-l` when removing a project-local
installation. See [development setup](docs/development.md) for local testing.

## Usage

Any Pi session can call `agy_consult`:

| Parameter | Meaning |
| --- | --- |
| `task` | The question, or the change and claim to verify. |
| `mode` | `advise` returns agy's answer. `verify` also returns `{verdict: PASS\|PARTIAL\|FAIL, head?, findings: [{severity, file, line?, failurePath, smallestFix}]}`. |
| `cwd` | Directory agy reads; defaults to the session's cwd. |
| `effort` | `low`, `medium`, `high` (default), or `xhigh`. |
| `timeoutSec` | Defaults to 600. The timeout and Pi's abort kill agy's whole process tree. |
| `background` | Defaults to `false`. With `true`, the tool returns at once with a consult id and the result or error arrives later as an `agy-consult-result` message that wakes an idle session. |

The tool runs, in `cwd`:

```sh
agy -p <preamble + task> --mode plan --sandbox --output-format json \
  --effort <effort> --add-dir <cwd> [--json-schema <verdict schema>]
```

agy reads files but cannot edit them, and headless mode denies its shell
commands, so put a diff or command output in the task. agy uses its own
sign-in; the tool never reads or passes its OAuth token. Each call uses your
Antigravity quota. See [agy_consult](docs/reference.md#agy_consult) for flag
details.

## Antigravity terms

[Antigravity's additional terms](https://antigravity.google/terms/), clause 6
(updated 2026-12-01), decide what this extension may do:

- **Allowed:** running the unmodified harness through its supported interfaces,
  including "calling it as a tool or subagent from another harness" and "using
  the Antigravity CLI in headless mode". `agy_consult` does this: agy runs its
  own agent, tools, and prompt, and Pi only reads the answer.
- **Not allowed:** clause 6(b), "repurposing the Antigravity harness to act as a
  raw model proxy for an external agent loop or inference backend". The
  `antigravity-acp` provider does this: Pi's agent loop drives agy as its model,
  sends Pi's prompt and history, and runs the tool calls itself.

The provider code stays for reference and testing behind `PI_AGY_PROVIDER=1`.
Do not use it as the model behind Pi's agent loop on an Antigravity account.

## Opt-in provider

With `PI_AGY_PROVIDER=1`, the extension also registers the `antigravity-acp`
provider and the `/agy-acp` command. Use `/model` to select a model under
`antigravity-acp` (or run `/agy-acp refresh` to force a live catalog refresh).
Available models and reasoning levels are discovered dynamically from your
Antigravity account and cached locally in `catalog.json`.

| Command | Purpose |
| --- | --- |
| `/agy-acp` or `/agy-acp status` | Show runtime state, account details, models, sessions, and the last turn. |
| `/agy-acp quota [used\|remaining]` | Show account details, grouped quota bars, and reset countdowns (remembers the last selected mode). |
| `/agy-acp refresh` | Force a live model catalog refresh from `agy` without starting a conversation. |
| `/agy-acp reset` | Dispose the ACP runtime and clear sessions, quota cache, and warning history; the next request rebuilds from Pi's history. |

After an Antigravity turn settles, the status bar shows quota usage (for example,
`AGY 20%`, or `AGY 80%` in `remaining` mode) and warns when quota is low; see
[quota status](docs/reference.md#quota-status-and-warnings).

A pilot [keep-going nudge](docs/reference.md#keep-going-nudge-pilot) can ask
Antigravity models to take a next step they announced but did not take. It is
off unless the lane is listed in `~/.pi/agent/agy-nudge.json`.

Default prices are zero, not a promise of free calls. Pi pricing overrides are
used when configured.

## More information

- [Reference](docs/reference.md): commands, quota UI, configuration, stored data, model discovery, and limits.
- [Development](docs/development.md): local setup, source layout, verification, and CI.
- [Architecture](docs/architecture.md): runtime, transport, security boundaries, and SQLite telemetry internals.
- [Changelog](CHANGELOG.md): release history and upcoming changes.
- [Attribution](NOTICE) and [MIT license](LICENSE).

For contributions, see [CONTRIBUTING.md](https://github.com/fdkevin0/pi-agy-acp/blob/main/CONTRIBUTING.md). Report vulnerabilities through the [security policy](https://github.com/fdkevin0/pi-agy-acp/blob/main/SECURITY.md).
