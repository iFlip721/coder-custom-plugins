# Entanglement

Entanglement connects Coder-Harness agents to [Weft](https://weavemindai.github.io/weft/),
the AI-orchestration language and runtime from WeaveMind: programs written as
graphs of typed nodes, where each node runs a model, calls an API, holds a
database, or asks a person, and the compiler proves the wiring before anything
runs.

## What it does

- **Ten host tools** that drive the `weft` CLI for the build-and-run loop:
  `weft_status`, `weft_new`, `weft_describe_nodes`, `weft_validate`,
  `weft_run` (detached, with `target`/`from`/`group`/`fire`/`seed`/example
  cuts), `weft_wait`, `weft_runs`, `weft_events` (the run journal),
  `weft_logs`, and `weft_stop`. Output is bounded, cancellations propagate,
  and a missing `weft` install answers with the install instructions instead
  of a crash.
- **One embedded skill**, `weft-orchestration`: the weft project shape, the
  ground-truth rules (catalog and compiler over memory), the build loop,
  command discipline, source-writing rules, and safety layers, so an agent can
  build and debug weft programs without loading the whole book.

## Requirements

- A Weft runtime on the machine the agent runs on. Install it with
  `curl -fsSL https://weft.weavemind.ai/install.sh | bash` (Docker required;
  see [the install page](https://weavemindai.github.io/weft/start/install.html)).
  The tools work for inspection even before a project exists; `weft` itself is
  resolved from `weftCommand` below.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `weftCommand` | `weft` | The weft executable, on `PATH` or an absolute path. |
| `commandTimeoutMs` | `300000` | Cap on one CLI invocation; the child is terminated when it hits. |
| `maxOutputChars` | `40000` | Command output is truncated past this many characters, marked as such. |

Set them on the `entanglement` row in the profile patch, e.g.
`config: { weftCommand: /home/you/weft/target/release/weft }`.

## Limitations

- Version one covers the build-and-run loop. Lifecycle and connection verbs
  (`activate`, `deactivate`, `resync`, `infra`, `connect`, `freeze`, `diff`,
  `tree`, cloud targets) are not wrapped; the bundled skill tells the agent to
  run those as `weft ...` commands through the shell tool, with the same
  non-interactive discipline.
- The tools assume a local machine install of weft; cloud targets (`--on`) are
  not exposed as parameters yet.
- The plugin ships no Weft code and starts no Weft process itself; it drives
  an existing install.

## Provenance

The bundled skill is original writing for this plugin. It condenses workflow
knowledge from the Weft Book and the Tangle assistant template, © 2026
WeaveMind, Inc., from https://github.com/WeaveMindAI/weft, used under the
O'Saasy License Agreement. See `NOTICE.md`.
