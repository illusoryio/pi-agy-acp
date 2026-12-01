/**
 * Pilot "keep going" nudge. When an `antigravity-acp` run ends on a reply that
 * names its next step without taking it, `agent_before_settle` appends one
 * harness message asking the model to take that step, at most once per prompt.
 * Off unless the Rex lane's label is listed in `<agent dir>/agy-nudge.json`.
 * @module pi-agy-acp/nudge
 */

import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  getAgentDir,
  type AgentBeforeSettleEvent,
  type AgentBeforeSettleEventResult,
} from '@earendil-works/pi-coding-agent'

/** `customType` of the nudge message in the session. */
export const NUDGE_TYPE = 'agy-nudge'
export const NUDGE_TEXT =
  "Harness: you ended your turn after naming a next step. Do that step now. If something blocks it, say exactly what blocks it and what you already tried; don't hand off work you can do yourself."

/** Custom messages another agent sends; like a user prompt, each one re-arms the nudge. */
const PROMPT_TYPES = new Set([
  'herdr-tab-mail',
  'peer-message',
  'subagent-notification',
])
const PROMISE =
  /\b(?:next(?: step)?\s*:|i will\b|i'll\b|going to\b|proceeding to\b|preparing to\b|about to\b|now running\b)/i
const DECISION =
  /\?|\b(?:let me know|should i|shall i|would you like|do you want|if you(?:'d| would)? (?:like|want|prefer)|please (?:confirm|advise|decide|approve)|your (?:call|decision|approval|go-ahead))\b/i

type ContextMessage =
  AgentBeforeSettleEvent['context']['contextMessages'][number]

/**
 * Whether the run's final reply came from `provider`, ended its turn, and
 * announces a next step without asking anything, with no nudge since the
 * newest user or peer prompt.
 * @param messages - the session's projected context messages.
 * @param provider - the provider whose replies are nudged.
 * @returns true when the reply should be nudged.
 */
export function promisesNextStep(
  messages: readonly ContextMessage[],
  provider: string,
): boolean {
  let reply: Extract<ContextMessage, { role: 'assistant' }> | undefined
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as ContextMessage
    if (message.role === 'custom' && message.customType === NUDGE_TYPE)
      return false
    if (
      message.role === 'user' ||
      (message.role === 'custom' && PROMPT_TYPES.has(message.customType))
    )
      break
    if (message.role === 'assistant') reply ??= message
  }
  if (reply?.provider !== provider || reply.stopReason !== 'stop') return false
  const text = reply.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
    .trimEnd()
  return PROMISE.test(text.slice(-600)) && !DECISION.test(text.slice(-300))
}

const labels = new Map<string, string>()

/**
 * Resolve a Rex session id to its label, the name `tab_list` shows for the lane.
 * Rex exports only the id (`REX_SESSION`), so the label comes from `rex session ls`.
 */
function rexLabel(
  session: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const known = labels.get(session)
  if (known !== undefined) return Promise.resolve(known)
  const dir = env.REX_BIN_DIR?.trim()
  const bin = dir && existsSync(join(dir, 'rex')) ? join(dir, 'rex') : 'rex'
  return new Promise((resolve) => {
    execFile(
      bin,
      ['session', 'ls', '--json'],
      { timeout: 3_000, env },
      (error, stdout) => {
        if (error) return resolve(undefined)
        try {
          const listing = JSON.parse(stdout) as {
            sessions?: { session_id?: unknown; label?: unknown }[]
          }
          const label = listing.sessions?.find(
            (s) => s.session_id === session,
          )?.label
          if (typeof label !== 'string' || label.trim() === '')
            return resolve(undefined)
          labels.set(session, label.trim())
          resolve(label.trim())
        } catch {
          resolve(undefined)
        }
      },
    )
  })
}

function allowedLanes(): string[] {
  try {
    const parsed = JSON.parse(
      readFileSync(join(getAgentDir(), 'agy-nudge.json'), 'utf8'),
    ) as { lanes?: unknown }
    return Array.isArray(parsed.lanes)
      ? parsed.lanes.filter((lane): lane is string => typeof lane === 'string')
      : []
  } catch {
    return []
  }
}

/**
 * The pilot lane this process runs as, or undefined when the nudge is off:
 * `PI_AGY_NUDGE=0`, a subagent worker, outside a Rex lane, or a lane missing
 * from the allowlist, which is re-read on every call.
 * @param env - process environment.
 * @returns the allowlisted lane label.
 */
export async function pilotLane(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  if (env.PI_AGY_NUDGE === '0') return undefined
  if (
    env.PI_AGENT_ID ||
    env.PI_REX_WORKER_ID ||
    Number(env.PI_SUBAGENT_DEPTH) > 0
  )
    return undefined
  const session = env.REX_SESSION?.trim()
  if (!session) return undefined
  const lanes = allowedLanes()
  if (lanes.length === 0) return undefined
  const label = await rexLabel(session, env)
  return label !== undefined && lanes.includes(label) ? label : undefined
}

/**
 * `agent_before_settle` handler: nudge a pilot lane whose run ended on an
 * untaken next step, and log one line per nudge to `<home>/nudge.log`.
 * @param event - the boundary event.
 * @param provider - this extension's provider id.
 * @param home - the extension's Antigravity home.
 * @returns the nudge entry and a continuation, or undefined.
 */
export async function keepGoing(
  event: AgentBeforeSettleEvent,
  provider: string,
  home: string,
): Promise<AgentBeforeSettleEventResult | undefined> {
  const { contextMessages, pendingMessages } = event.context
  if (event.outcome !== 'completed' || pendingMessages.length > 0) return
  if (!promisesNextStep(contextMessages, provider)) return
  const lane = await pilotLane()
  if (lane === undefined) return
  try {
    mkdirSync(home, { recursive: true })
    appendFileSync(
      join(home, 'nudge.log'),
      `${new Date().toISOString()} nudge lane=${lane} pid=${process.pid}\n`,
    )
  } catch {}
  return {
    entries: [
      ...event.entries,
      {
        type: 'custom_message',
        customType: NUDGE_TYPE,
        content: NUDGE_TEXT,
        display: true,
      },
    ],
    continue: true,
  }
}
