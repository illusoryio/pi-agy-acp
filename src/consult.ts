import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { resolveAgyBinary, type CommandRunner } from './preflight.ts'

const CONSULT_MODES = ['advise', 'verify'] as const
type ConsultMode = (typeof CONSULT_MODES)[number]
const CONSULT_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const
type ConsultEffort = (typeof CONSULT_EFFORTS)[number]
const VERDICTS = ['PASS', 'PARTIAL', 'FAIL'] as const

const DEFAULT_EFFORT: ConsultEffort = 'high'
const DEFAULT_TIMEOUT_SEC = 600
const STDERR_TAIL_CHARS = 2000

interface Finding {
  severity: string
  file: string
  line?: number
  failurePath: string
  smallestFix: string
}

interface Verdict {
  verdict: (typeof VERDICTS)[number]
  head?: string
  findings: Finding[]
}

interface ConsultRequest {
  task: string
  mode: ConsultMode
  cwd: string
  effort: ConsultEffort
}

interface ConsultResult {
  answer: string
  verdict?: Verdict
  deniedActions: string[]
  conversationId?: string
}

const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: VERDICTS },
    head: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'integer' },
          failurePath: { type: 'string' },
          smallestFix: { type: 'string' },
        },
        required: ['severity', 'file', 'failurePath', 'smallestFix'],
      },
    },
  },
  required: ['verdict', 'findings'],
}

const READ_ONLY =
  'Read files only with your file viewing and search tools: shell commands are denied here and a denied command ends your turn with no answer. Modify nothing and write no implementation plan or other artifact. Put your complete answer in your final reply.'

const PREAMBLE: Record<ConsultMode, string> = {
  advise: `Another coding agent is consulting you as a read-only advisor. ${READ_ONLY}`,
  verify: `Another coding agent is asking you for an independent, read-only verification. ${READ_ONLY} Check the change or claim below against the real files. Return PASS when it fully holds, PARTIAL when it holds with gaps, and FAIL when it does not. Give each defect as a finding with the failure path a user would hit and the smallest fix. Set head to the commit you reviewed when the task names one.`,
}

// The fixed preamble keeps agy from expanding a task that starts with `/` as a slash command.
function consultArgv(binary: string, request: ConsultRequest): string[] {
  return [
    binary,
    '-p',
    `${PREAMBLE[request.mode]}\n\nTask:\n${request.task}`,
    '--mode',
    'plan',
    '--sandbox',
    '--output-format',
    'json',
    '--effort',
    request.effort,
    '--add-dir',
    request.cwd,
    ...(request.mode === 'verify'
      ? ['--json-schema', JSON.stringify(VERDICT_SCHEMA)]
      : []),
  ]
}

const stringEnum = <T extends readonly string[]>(values: T) =>
  Type.Unsafe<T[number]>({ type: 'string', enum: [...values] })

const tail = (text: string) => text.trim().slice(-STDERR_TAIL_CHARS)

function asVerdict(value: unknown): Verdict | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const v = value as Partial<Verdict>
  return VERDICTS.includes(v.verdict as Verdict['verdict']) &&
    Array.isArray(v.findings)
    ? (v as Verdict)
    : undefined
}

function parseConsultOutput(
  stdout: string,
  mode: ConsultMode,
  stderr = '',
): ConsultResult {
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(stdout)
  } catch {
    throw new Error(
      `agy_consult: agy printed no JSON result: ${tail(stdout || stderr)}`,
    )
  }
  if (raw.status !== 'SUCCESS')
    throw new Error(
      `agy_consult: agy finished with status ${String(raw.status)}: ${tail(stderr)}`,
    )
  const answer = typeof raw.response === 'string' ? raw.response.trim() : ''
  const deniedActions = Array.isArray(raw.denied_actions)
    ? raw.denied_actions.map((d: { display_name?: string; action?: string }) =>
        `${d.display_name ?? '?'} (${d.action ?? '?'})`,
      )
    : []
  const verdict = mode === 'verify' ? asVerdict(raw.structured_output) : undefined
  if (mode === 'verify' && !verdict)
    throw new Error(
      `agy_consult: agy returned no valid verdict object: ${tail(answer || stderr)}`,
    )
  if (!answer && !verdict)
    throw new Error(`agy_consult: agy produced no answer: ${tail(stderr)}`)
  return {
    answer,
    verdict,
    deniedActions,
    conversationId:
      typeof raw.conversation_id === 'string' ? raw.conversation_id : undefined,
  }
}

async function consult(
  run: CommandRunner,
  binary: string,
  request: ConsultRequest,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ConsultResult> {
  const out = await run(consultArgv(binary, request), timeoutMs, {
    cwd: request.cwd,
    signal,
  })
  if (out.abortedBy === 'signal') throw new Error('agy_consult: aborted')
  if (out.abortedBy === 'timeout')
    throw new Error(`agy_consult: agy timed out after ${timeoutMs / 1000}s`)
  if (out.abortedBy !== undefined || out.code !== 0)
    throw new Error(
      `agy_consult: agy exited with code ${out.code}: ${tail(out.stderr)}`,
    )
  return parseConsultOutput(out.stdout, request.mode, out.stderr)
}

function formatResult(result: ConsultResult): string {
  return [
    result.answer,
    result.deniedActions.length > 0
      ? `agy was denied: ${result.deniedActions.join(', ')}`
      : '',
    result.verdict ? `Verdict:\n${JSON.stringify(result.verdict, null, 2)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Register `agy_consult`, which runs the official `agy` CLI headless and read-only as a tool. */
export function registerConsultTool(
  pi: ExtensionAPI,
  command: string,
  run: CommandRunner,
): void {
  const running = new Map<string, AbortController>()
  pi.on('session_shutdown', () => {
    for (const controller of running.values()) controller.abort()
    running.clear()
  })

  function startInBackground(request: ConsultRequest, timeoutMs: number) {
    const binary = resolveAgyBinary(command)
    const id = randomUUID().slice(0, 8)
    const controller = new AbortController()
    const startedAt = Date.now()
    running.set(id, controller)
    const report = (outcome: string, content: string, details: object) => {
      running.delete(id)
      if (controller.signal.aborted) return
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000)
      pi.sendMessage(
        {
          customType: 'agy-consult-result',
          content: `agy_consult ${id} (${request.mode}) ${outcome} after ${elapsedSec}s${content}`,
          display: true,
          details: { id, mode: request.mode, elapsedSec, ...details },
        },
        { triggerTurn: true, deliverAs: 'followUp' },
      )
    }
    consult(run, binary, request, timeoutMs, controller.signal).then(
      (result) => report('finished', `\n\n${formatResult(result)}`, result),
      (error: Error) => report('failed', `: ${error.message}`, { error: error.message }),
    )
    return {
      content: [
        {
          type: 'text' as const,
          text: `agy_consult ${id} started in the background (${request.mode}, effort ${request.effort}, timeout ${timeoutMs / 1000}s); the result arrives as a message`,
        },
      ],
      details: { id },
    }
  }

  pi.registerTool({
    name: 'agy_consult',
    label: 'Antigravity consult',
    description:
      'Ask Antigravity (the official agy CLI, run headless in plan mode and sandboxed) for advice or an independent verification. agy reads files under cwd but cannot edit files or run shell commands, so put diffs or command output in the task. verify mode returns a verdict object {verdict: PASS|PARTIAL|FAIL, head?, findings[]}. With background: true it returns at once with a consult id and the result arrives later as a message.',
    promptSnippet:
      'Ask Antigravity (agy) for read-only advice or an independent verification verdict',
    promptGuidelines: [
      'Use agy_consult for a second opinion or a cross-vendor verification; agy_consult cannot run commands, so include any diff it must review in the task.',
      'Pass background: true to agy_consult when you have other work to do while agy thinks; it returns at once and the result arrives later as a message.',
    ],
    parameters: Type.Object({
      task: Type.String({ description: 'The question, or the change and claim to verify.' }),
      mode: stringEnum(CONSULT_MODES),
      cwd: Type.Optional(
        Type.String({ description: 'Directory agy works in; defaults to the session cwd.' }),
      ),
      effort: Type.Optional(stringEnum(CONSULT_EFFORTS)),
      timeoutSec: Type.Optional(
        Type.Number({ minimum: 1, description: `Defaults to ${DEFAULT_TIMEOUT_SEC}.` }),
      ),
      background: Type.Optional(
        Type.Boolean({
          description:
            'Return at once with a consult id and deliver the result later as a message. Defaults to false.',
        }),
      ),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const request: ConsultRequest = {
        task: params.task,
        mode: params.mode,
        cwd: resolve(ctx.cwd, (params.cwd ?? '.').replace(/^@/, '')),
        effort: params.effort ?? DEFAULT_EFFORT,
      }
      const timeoutMs = (params.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000
      if (params.background) return startInBackground(request, timeoutMs)
      const result = await consult(
        run,
        resolveAgyBinary(command),
        request,
        timeoutMs,
        signal,
      )
      return {
        content: [{ type: 'text', text: formatResult(result) }],
        details: result,
      }
    },
  })
}
