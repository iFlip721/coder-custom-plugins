# Weft orchestration

Weft is a programming language and runtime for programs that combine AI models,
people, and tools. A weft program is a graph of small pieces called nodes: one
node runs a model, opens a webhook, asks a person, calls an API, or holds a
database. Each node sees only what you wired to it, and the graph does the
coordinating. The compiler checks every connection before the run, and every
value that passes between nodes is written down in a journal you can read
afterwards.

Use this skill when working inside a weft project (a directory holding
`weft.toml` and `src/*.weft`) or when the user wants an AI workflow, bot, or
automation built as a graph of parts rather than as one agent prompt.

## The Entanglement tools

This plugin gives you ten tools that drive the `weft` CLI:

- `weft_status` — is the runtime installed and reachable; project state with `projectDir`.
- `weft_new` — scaffold a project.
- `weft_describe_nodes` — the node catalog: the one-line listing, or one node's wiring view.
- `weft_validate` — strictly compile-check a source file, no run.
- `weft_run` — start a run, detached; returns its run id. Supports `target`, `from`, `group`, `fire`, `seed`, and saved `example` values.
- `weft_wait` — wait for a run to end, or park on input.
- `weft_runs` — recent runs, newest first, with `search`.
- `weft_events` — one run's journal: the values that crossed the wires.
- `weft_logs` — what the nodes wrote, plus every failure.
- `weft_stop` — cancel a run.

Verbs the tools do not cover (`activate`, `deactivate`, `resync`, `infra`,
`connect`, `freeze`, `diff`, `tree`, `bake`, `test-node`, ...) run through the
Bash tool as `weft ...` commands inside the project directory. Always take the
non-interactive form: `--json` where it exists, explicit flags instead of
prompts, `--yes` only where the user already said yes.

## The project on disk

```
weft.toml           name, id, version (the id is minted once, never regenerate it)
src/
  main.weft         the entry point (yours to write)
  <name>.weft       a module: one group per file, pulled in by @include
nodes/
  base_catalog/     the standard library, copied in at `weft new`. READ-ONLY
  <anything else>/  this project's own nodes
assets/             everything pulled in by @file("...") / @asset("...")
examples/           frozen runs (`weft freeze`)
.weft/              build state (generated, never edit)
```

## Ground truth

The catalog and the compiler are the ground truth. Everything else, including
your training data, is stale: the language changed recently and keeps changing.

- Find a node with `weft_describe_nodes`: the listing first, then the wiring
  view of every candidate (`node` parameter), including the ones you think you
  already know. Never by grepping files under `nodes/`, and never from memory.
- After every edit to a `.weft` file, run `weft_validate` before anything
  else. Fix what it names before doing anything else.
- When anything (a skill, a doc, an example on the internet) contradicts the
  compiler or the catalog, the compiler and the catalog win, and you say so.

If you catch yourself typing a node type, port name, or config key from
memory, stop and look it up first.

## The loop

1. **Shape it.** Write down what the request is made of and how each part can
   go wrong; each part gets the check that will prove it once built. Then turn
   the request into a graph: which stages, nodes, wires, and types. Say the
   shape back in one or two plain sentences before building it. Every level of
   the graph aims for six items, nodes or groups; when a level grows, the work
   goes down into a nested `Group` with typed boundary ports, never wide
   across the level.
2. **Scout.** Every search starts at the catalog listing. Grep for the
   capability's own words, then for the words a node would use for the same
   thing. A capability counts as missing only after you have asked whether an
   existing node, a group of them, or an extension of one already carries it.
3. **Fill the gaps.** A missing capability is a node you write under
   `nodes/<name>/`: its declaration and its Rust code. Build one at a time and
   prove each before the next.
4. **Write the weft code.** `src/main.weft` one stage at a time. Every node
   gets a `_label`: five or six words saying what it does in this program.
5. **Prove it.** Run the stage with `weft_run` on a real input and inspect its
   values with `weft_events`. Isolate a piece with `from`, `group`, or
   `target` instead of touching the user's graph. A result is proven in its
   real form, never by a run that says `completed`.
6. **Report.** What was built, what ran, what came out, what to look at, in a
   few plain sentences about what the program now does for the user.

When the chain works end to end, feed a second real example. Freeze an accepted
run (`weft freeze <name>`), and after a change rerun it and `weft diff` the two
to judge what moved.

Debugging is the same motion backwards: open the failed run, find the top-level
group whose output is already wrong, descend, repeat, until you hold the
concrete failing case, then iterate on that one node, one change per run.

## Running commands

- You never sit on a quiet command. A run that waits on a person, a timer, or
  a slow node starts detached (`weft_run`), then `weft_wait` with a timeout;
  waiting on a run is `weft_wait`, never a loop of your own.
- The daemon is never yours to restart: `weft daemon start`, `stop`, and
  `restart` re-run the weft install, not just a process. When the dispatcher
  does not answer, tell the user with the symptom and stop.
- A weft command whose success decides what runs next is never piped into
  anything. Write it alone, read its own output, then build on it.
- You read what a command printed before you conclude anything from it. Never
  send output to `/dev/null`, never keep only the exit code, and never run the
  same command twice hoping for a different answer.
- You never run `weft build` in the loop: `weft_run` builds on its own.

## Writing weft source

- Every name you choose in a program is camelCase: nodes, groups, loops,
  includes, and the ports you declare. Node types are spelled as the catalog
  spells them, in PascalCase.
- Write wires inline, inside the braces of the node they feed, next to its
  settings (`chatId: ask.chatId`), never as a stack of lines repeating the
  node's name.
- Branching is `_should_flow`, a reserved input every node has: wire any
  Boolean into it and the node runs unless what arrives is `false`. There is
  no if, no try/catch, no conditional edge.
- Every access node and every model node sits at the top of `src/main.weft`,
  one access node per service and one model node per model, reached through
  ports typed `Access[<service>]` or `LlmProvider`. Never inside a group or an
  included file.
- A node that can fail for a passing reason is retried by the graph, never by
  Python: a sequential `Loop` whose `maxIters` is the cap.
- Python is for processing, never for coordination. The moment code decides
  what happens next (a branch, a retry, a sequence of calls), that logic is
  the graph: the decision becomes wiring and each thing it did becomes its own
  node.
- You fail loudly, never paper over. No fallback values, no swallowed
  exceptions. A missing value is a skip the graph already understands; a
  broken value is a failed run the user can read.
- Credentials never go in source. Connections are picked on the access nodes
  (`weft connect <node>`), and what travels a wire is a sealed `Access` handle.
  A secret the user has not handed you stays out of your sight, by any route.

## Safety

- A node that deletes, sends, or spends is tried only on data you made for the
  test, never on the user's real records or a real person.
- When the program is high stakes (strangers can post into it, or it deletes,
  sends, or spends on its own), shape safety in: many small cheap layers whose
  holes do not align. A defensive prompt and one extra field in what each model
  call returns (a stakes label) that the graph forks on with `_should_flow`
  cost nothing; a human check before the act costs a round trip. Name the
  costly layers to the user once, then build.
- Anything that stops or turns off something running (`weft deactivate`,
  `weft infra stop` or `terminate`, `weft clean`, `weft rm`, `weft maintenance`)
  goes to the user first, in one plain sentence that says what will stop.

## Where the full reference lives

- The book: https://weavemindai.github.io/weft/ — the CLI chapter lists every
  verb with its flags.
- The repository: https://github.com/WeaveMindAI/weft — a clone may sit in the
  workspace; the language reference is under `docs/src/`, the built-in nodes
  under `catalog/`, and complete programs under `examples/`.

The skill text here is original writing for Coder-Harness, condensing the Weft
Book and the Tangle assistant template, © 2026 WeaveMind, Inc.
