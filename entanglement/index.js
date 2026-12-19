import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool, ToolArgsError } from '@coder-harness/dsh-tools'
import Schema from '@coder-harness/schemastery'

export const name = 'entanglement'
export const inject = ['tools', 'skills', 'workingDirectory']

export const Config = Schema.object({
  weftCommand: Schema.string().default('weft'),
  commandTimeoutMs: Schema.number().default(300000),
  maxOutputChars: Schema.number().default(40000),
})

const INSTALL_GUIDANCE = [
  'The weft command was not found on this machine.',
  'Install the Weft runtime with: curl -fsSL https://weft.weavemind.ai/install.sh | bash',
  'Docker is required; details: https://weavemindai.github.io/weft/start/install.html',
].join(' ')

const SKILL_NAME = 'weft-orchestration'
const SKILL_DESCRIPTION =
  'Build, run, and debug Weft AI-orchestration programs: graphs of models, tools, and people wired in .weft source. Use when working in a Weft project (weft.toml, src/*.weft), or when the user asks to build an AI workflow, bot, or automation with Weft.'
const SKILL_ASSET = new URL('./assets/weft-orchestration.md', import.meta.url)
const ASSET_DIR = fileURLToPath(new URL('./assets/', import.meta.url))

const PROJECT_DIR = {
  type: 'string',
  description:
    'Weft project directory, the folder holding weft.toml. Relative paths resolve against the session working directory; defaults to it.',
}

const NOT_INSTALLED = { exitCode: null, output: INSTALL_GUIDANCE, notInstalled: true }

function tryParseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function parseDurationMs(value) {
  const match = /^(\d+)\s*(s|m)$/i.exec(String(value).trim())
  if (!match) return undefined
  const amount = Number(match[1])
  if (amount <= 0) return undefined
  return match[2].toLowerCase() === 's' ? amount * 1000 : amount * 60 * 1000
}

function textBlock(text) {
  return [{ type: 'text', text }]
}

export function apply(ctx, config) {
  ctx.effect(() =>
    ctx.skills.register({
      name: SKILL_NAME,
      description: SKILL_DESCRIPTION,
      source: 'runtime',
      resourceBase: { kind: 'directory', path: ASSET_DIR },
      content: readFileSync(SKILL_ASSET, 'utf8'),
    }),
  )

  async function baseDir(exec) {
    const session =
      exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    return session ?? process.cwd()
  }

  function cap(text) {
    if (text.length <= config.maxOutputChars) return text
    return `${text.slice(0, config.maxOutputChars)}\n...[truncated ${text.length - config.maxOutputChars} characters]`
  }

  async function run(args, options) {
    const { cwd, timeoutMs = config.commandTimeoutMs, signal, stdin } = options
    const child = spawn(config.weftCommand, args, {
      cwd,
      env: process.env,
      signal,
      stdio: stdin === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      const escalation = setTimeout(() => child.kill('SIGKILL'), 5000)
      escalation.unref()
    }, timeoutMs)
    try {
      const { code } = await new Promise((resolvePromise, rejectPromise) => {
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk) => {
          stdout += chunk
        })
        child.stderr.on('data', (chunk) => {
          stderr += chunk
        })
        child.on('error', rejectPromise)
        child.on('close', (closeCode) => resolvePromise({ code: closeCode }))
      })
      const output = cap([stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join('\n'))
      return { exitCode: code, output, timedOut }
    } catch (error) {
      if (error?.code === 'ENOENT') return { ...NOT_INSTALLED }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async function projectDirFor(args, exec) {
    const base = await baseDir(exec)
    return args.projectDir === undefined ? base : isAbsolute(args.projectDir) ? args.projectDir : resolve(base, args.projectDir)
  }

  ctx.tools.register(
    defineTool({
      name: 'weft_status',
      description:
        'Report whether the Weft runtime is installed and reachable, and, when projectDir is given, the state of that Weft project: registration, triggers, infrastructure, and recent runs.',
      parameters: { projectDir: PROJECT_DIR },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            installed: { type: 'boolean', required: true },
            daemonRunning: { type: 'boolean' },
            detail: { type: 'string' },
            project: { type: 'json' },
          },
        },
        render: (_args, value) =>
          textBlock(
            value.installed
              ? [
                  `Weft runtime: ${value.daemonRunning ? 'reachable' : 'not reachable'}`,
                  value.detail,
                  value.project === undefined
                    ? ''
                    : `Project status:\n${typeof value.project === 'string' ? value.project : JSON.stringify(value.project, null, 2)}`,
                ]
                  .filter(Boolean)
                  .join('\n\n')
              : value.detail,
          ),
      },
      async execute(args, exec) {
        const daemon = await run(['daemon', 'status'], { cwd: await baseDir(exec), signal: exec.signal })
        if (daemon.notInstalled) return { installed: false, detail: daemon.output }
        const daemonRunning = daemon.exitCode === 0 && /running at/.test(daemon.output)
        const result = { installed: true, daemonRunning, detail: daemon.output }
        if (args.projectDir !== undefined) {
          const status = await run(['status', '--json'], {
            cwd: await projectDirFor(args, exec),
            signal: exec.signal,
          })
          if (status.notInstalled) return { installed: false, detail: status.output }
          result.project = tryParseJson(status.output) ?? status.output
        }
        return result
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_new',
      description:
        'Scaffold a new Weft project: weft.toml, src/main.weft, nodes/, and a git repo inside a new directory named <name> under parentDir.',
      parameters: {
        name: {
          type: 'string',
          required: true,
          description: 'Project name; the project directory is created as <parentDir>/<name>.',
        },
        parentDir: {
          type: 'string',
          description: 'Directory the project folder is created in. Defaults to the session working directory.',
        },
        assistant: {
          type: 'string',
          description:
            'AI assistant persona copied into the project (claude-code, cursor, codex, gemini-cli, and similar). Use none for a project without one. Defaults to none.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            created: { type: 'boolean', required: true },
            path: { type: 'string' },
            output: { type: 'string' },
          },
        },
        render: (_args, value) =>
          textBlock(
            value.created
              ? `Created project at ${value.path}\n${value.output}`
              : value.output,
          ),
      },
      async execute(args, exec) {
        const parent = await projectDirFor({ projectDir: args.parentDir }, exec)
        const assistant = args.assistant ?? 'none'
        const result = await run(['new', args.name, '--assistant', assistant, '--json'], {
          cwd: parent,
          signal: exec.signal,
        })
        if (result.notInstalled) return { created: false, output: result.output }
        const created = result.exitCode === 0
        return { created, path: created ? resolve(parent, args.name) : undefined, output: result.output }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_describe_nodes',
      description:
        'Explore the Weft node catalog of a project. Without node: the one-line listing of every node type (name, tags, what it does) plus the .weft files a program can @include. With node: the wiring view of that node type, its ports, types, and rules.',
      parameters: {
        node: {
          type: 'string',
          description: 'Node type as the catalog spells it (PascalCase), e.g. LlmInferenceJson. Omit for the full listing.',
        },
        projectDir: PROJECT_DIR,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            listing: { type: 'json' },
            output: { type: 'string' },
          },
        },
        render: (_args, value) => textBlock(value.output),
      },
      async execute(args, exec) {
        const cliArgs = args.node === undefined
          ? ['describe-nodes', '--list', '--json']
          : ['describe-nodes', '--node', args.node, '--compact', '--json']
        const result = await run(cliArgs, { cwd: await projectDirFor(args, exec), signal: exec.signal })
        if (result.notInstalled) return { output: result.output }
        return { listing: tryParseJson(result.output), output: result.output }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_validate',
      description:
        'Strictly compile-check a Weft source file against the project catalog, without running anything. Returns the compiler diagnostics: what is wrong, with file and line.',
      parameters: {
        file: {
          type: 'string',
          description: 'Source file to check, relative to the project directory. Defaults to src/main.weft.',
        },
        projectDir: PROJECT_DIR,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            valid: { type: 'boolean', required: true },
            diagnostics: { type: 'json' },
            output: { type: 'string' },
          },
        },
        render: (_args, value) =>
          textBlock(value.valid ? `The file compiles.\n${value.output}` : `The file does not compile:\n${value.output}`),
      },
      async execute(args, exec) {
        const dir = await projectDirFor(args, exec)
        const file = args.file ?? 'src/main.weft'
        const source = readFileSync(resolve(dir, file), 'utf8')
        const result = await run(['validate', '--file', file], {
          cwd: dir,
          signal: exec.signal,
          stdin: source,
        })
        if (result.notInstalled) return { valid: false, output: result.output }
        return {
          valid: result.exitCode === 0,
          diagnostics: tryParseJson(result.output),
          output: result.output,
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_run',
      description:
        'Start a Weft run of a project, detached: the project is built if needed, the run starts, and this returns with its run id. Use weft_wait to follow it, weft_events to read its journal.',
      parameters: {
        projectDir: PROJECT_DIR,
        example: {
          type: 'string',
          description: 'Saved example name (examples/<name>.json) whose starting values seed the run.',
        },
        target: {
          type: 'array',
          items: { type: 'string' },
          description: 'Node ids to run, each with what it needs; nothing else runs. Repeat by listing several.',
        },
        from: {
          type: 'object',
          additionalProperties: true,
          description: 'Start at these nodes, handing these ports their values: {nodeId: value}. A handed port keeps its value.',
        },
        group: {
          type: 'object',
          additionalProperties: true,
          description: 'Run one group or included file on its own with these input values: {name: values}.',
        },
        fire: {
          type: 'object',
          additionalProperties: true,
          description: 'Fire exactly one trigger with this event: {trigger: event}. One per run.',
        },
        seed: {
          type: 'boolean',
          description: 'Reuse completed work from earlier runs of the project whose slice of the program did not change.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            started: { type: 'boolean', required: true },
            runId: { type: 'string' },
            version: { type: 'string' },
            output: { type: 'string' },
          },
        },
        render: (_args, value) =>
          textBlock(
            value.started
              ? `Started run ${value.runId}${value.version ? ` on version ${value.version}` : ''}.\n${value.output}`
              : value.output,
          ),
      },
      async execute(args, exec) {
        const cliArgs = ['run', '--detach']
        if (args.example !== undefined) cliArgs.push(args.example)
        for (const target of args.target ?? []) cliArgs.push('--target', target)
        for (const [node, value] of Object.entries(args.from ?? {})) {
          cliArgs.push('--from', `${node}=${JSON.stringify(value)}`)
        }
        for (const [name, value] of Object.entries(args.group ?? {})) {
          cliArgs.push('--group', `${name}=${JSON.stringify(value)}`)
        }
        for (const [trigger, value] of Object.entries(args.fire ?? {})) {
          cliArgs.push('--fire', `${trigger}=${JSON.stringify(value)}`)
        }
        if (args.seed) cliArgs.push('--seed')
        const result = await run(cliArgs, { cwd: await projectDirFor(args, exec), signal: exec.signal })
        if (result.notInstalled) return { started: false, output: result.output }
        const match = /started run (\S+) on version (\S+)/.exec(result.output)
        return {
          started: result.exitCode === 0,
          runId: match?.[1],
          version: match?.[2],
          output: result.output,
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_wait',
      description:
        'Wait for a detached Weft run to end and report how it ended. With waitingForInput, returns as soon as the run parks on a person or a service instead of only when it ends.',
      parameters: {
        runId: { type: 'string', required: true, description: 'The run to wait for.' },
        timeout: {
          type: 'string',
          description: 'How long to wait, e.g. 30s or 10m; between 1s and 10m. Defaults to 10m. A timeout only ends the waiting; the run carries on.',
        },
        waitingForInput: {
          type: 'boolean',
          description: 'Return as soon as the run waits for input (a person or a service), not only when it ends.',
        },
        projectDir: PROJECT_DIR,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: {
              type: 'string',
              required: true,
              description: 'completed, failed, waiting_for_input, still_running, or error.',
            },
            exitCode: { type: 'integer' },
            timedOut: { type: 'boolean' },
            output: { type: 'string' },
          },
        },
        render: (_args, value) =>
          textBlock(
            value.timedOut
              ? `The wait was cut short by the tool timeout; the run carries on.\n${value.output}`
              : `Run outcome: ${value.status} (exit ${value.exitCode}).\n${value.output}`,
          ),
      },
      async execute(args, exec) {
        const waitMs = args.timeout === undefined ? 600000 : parseDurationMs(args.timeout)
        if (waitMs === undefined || waitMs < 1000 || waitMs > 600000) {
          throw new ToolArgsError(['timeout must be a duration between 1s and 10m, e.g. 30s or 10m'])
        }
        const cliArgs = ['wait', args.runId, '--timeout', args.timeout ?? '10m']
        if (args.waitingForInput) cliArgs.push('--waiting-for-input')
        const result = await run(cliArgs, {
          cwd: await projectDirFor(args, exec),
          timeoutMs: waitMs + 30000,
          signal: exec.signal,
        })
        if (result.notInstalled) return { status: 'error', output: result.output }
        const status =
          result.exitCode === 0
            ? 'completed'
            : result.exitCode === 10
              ? 'failed'
              : result.exitCode === 11
                ? 'waiting_for_input'
                : result.exitCode === 12
                  ? 'still_running'
                  : 'error'
        return { status, exitCode: result.exitCode, timedOut: result.timedOut, output: result.output }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_runs',
      description: 'List a project’s recent Weft runs, newest first.',
      parameters: {
        projectDir: PROJECT_DIR,
        limit: { type: 'integer', description: 'How many runs to list. Defaults to 20.' },
        search: {
          type: 'string',
          description: 'Keep only finished runs whose recorded values carry every one of these words.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            runs: { type: 'json' },
            output: { type: 'string' },
          },
        },
        render: (_args, value) => textBlock(value.output),
      },
      async execute(args, exec) {
        const cliArgs = ['runs', '--json', '--limit', String(args.limit ?? 20)]
        if (args.search !== undefined) cliArgs.push('--search', args.search)
        const result = await run(cliArgs, { cwd: await projectDirFor(args, exec), signal: exec.signal })
        if (result.notInstalled) return { output: result.output }
        return { runs: tryParseJson(result.output), output: result.output }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_events',
      description:
        'Read one Weft run’s journal: its events in order, the values that crossed the wires, node by node.',
      parameters: {
        runId: { type: 'string', required: true, description: 'The run to read.' },
        node: {
          type: 'string',
          description: 'Only events of this node, named the way the program that ran names it. An included-file node is includeName.nodeId.',
        },
        kind: { type: 'string', description: 'Only events of this kind.' },
        full: { type: 'boolean', description: 'Include whole values, not summaries.' },
        projectDir: PROJECT_DIR,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            events: { type: 'json' },
            output: { type: 'string' },
          },
        },
        render: (_args, value) => textBlock(value.output),
      },
      async execute(args, exec) {
        const cliArgs = ['events', args.runId, '--json']
        if (args.node !== undefined) cliArgs.push('--node', args.node)
        if (args.kind !== undefined) cliArgs.push('--kind', args.kind)
        if (args.full) cliArgs.push('--full')
        const result = await run(cliArgs, { cwd: await projectDirFor(args, exec), signal: exec.signal })
        if (result.notInstalled) return { output: result.output }
        return { events: tryParseJson(result.output), output: result.output }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_logs',
      description: 'Read what a Weft run’s nodes wrote, plus every failure. A run that wrote nothing lists what it skipped and why.',
      parameters: {
        runId: { type: 'string', description: 'The run to read. Omit for the project’s most recent run.' },
        limit: { type: 'integer', description: 'Maximum log lines. Defaults to 200.' },
        projectDir: PROJECT_DIR,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            logs: { type: 'json' },
            output: { type: 'string' },
          },
        },
        render: (_args, value) => textBlock(value.output),
      },
      async execute(args, exec) {
        const cliArgs = ['logs', '--json', '--limit', String(args.limit ?? 200)]
        if (args.runId !== undefined) cliArgs.splice(1, 0, args.runId)
        const result = await run(cliArgs, { cwd: await projectDirFor(args, exec), signal: exec.signal })
        if (result.notInstalled) return { output: result.output }
        return { logs: tryParseJson(result.output), output: result.output }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'weft_stop',
      description: 'Cancel a Weft run that is going now.',
      parameters: {
        runId: { type: 'string', required: true, description: 'The run to cancel.' },
        projectDir: PROJECT_DIR,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            stopped: { type: 'boolean', required: true },
            output: { type: 'string' },
          },
        },
        render: (_args, value) => textBlock(value.stopped ? `Cancelled.\n${value.output}` : value.output),
      },
      async execute(args, exec) {
        const result = await run(['stop', args.runId], {
          cwd: await projectDirFor(args, exec),
          signal: exec.signal,
        })
        if (result.notInstalled) return { stopped: false, output: result.output }
        return { stopped: result.exitCode === 0, output: result.output }
      },
    }),
  )
}
