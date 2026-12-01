import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import extension from '../index.ts'

process.env.PI_AGY_PROVIDER = '1'

const provider = 'antigravity-acp'
const NUDGE =
  "Harness: you ended your turn after naming a next step. Do that step now. If something blocks it, say exactly what blocks it and what you already tried; don't hand off work you can do yourself."
// The sdk lane's turn end of 2026-12-01 03:53Z.
const PROMISE = [
  'I am preparing to run the live iPhone 14 Pro crawl (`t4`) next, which is not dependent on the submission of PR #11525.',
  '',
  '**Current Status:**',
  '- **PR #11519 (`t3`):** Queued and being watched (`proc_3cb1`).',
  '- **PR #11525 (`t2`):** Fix ready, awaiting guidance on the local stack cleanup.',
  '- **Next:** Proceeding to the live iPhone 14 Pro (`86cd38ec`) Settings crawl.',
].join('\n')
const QUESTION =
  'The fix is ready. Next: I can run the live crawl. Should I run it on the iPhone 14 Pro or wait for the stack cleanup?'
const DONE = 'All three PRs are merged and the crawl report is attached to STL-6918.'

const user = (text) => ({ role: 'user', content: text, timestamp: 1 })
const peer = (text) => ({
  role: 'custom',
  customType: 'herdr-tab-mail',
  content: text,
  display: true,
  timestamp: 1,
})
const nudge = () => ({
  role: 'custom',
  customType: 'agy-nudge',
  content: NUDGE,
  display: true,
  timestamp: 1,
})
const reply = (text, overrides = {}) => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  api: 'antigravity-acp',
  provider,
  model: 'gemini-4-neon',
  usage: {},
  stopReason: 'stop',
  timestamp: 1,
  ...overrides,
})
const toolCall = (text) =>
  reply(text, {
    stopReason: 'toolUse',
    content: [
      { type: 'text', text },
      { type: 'toolCall', id: 'c1', name: 'bash', arguments: {} },
    ],
  })

const event = (messages, overrides = {}) => ({
  type: 'agent_before_settle',
  outcome: 'completed',
  entries: [],
  continue: false,
  context: {
    contextEntries: [],
    contextMessages: messages,
    llmMessages: [],
    pendingMessages: [],
    canContinue: false,
  },
  ...overrides,
})

const ENV_KEYS = [
  'PI_AGY_HOME',
  'PI_AGY_COMMAND',
  'PI_CODING_AGENT_DIR',
  'REX_SESSION',
  'REX_BIN_DIR',
  'PI_AGY_NUDGE',
  'PI_AGENT_ID',
  'PI_REX_WORKER_ID',
  'PI_SUBAGENT_DEPTH',
]

/** Mount the extension as the Rex lane `sdk` with the allowlist `lanes`. */
function lane(t, lanes = ['sdk']) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-nudge-'))
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  for (const key of ENV_KEYS) delete process.env[key]
  const rex = join(dir, 'bin', 'rex')
  writeFileSync(join(dir, 'catalog.json'), '{}')
  mkdirSync(join(dir, 'bin'))
  writeFileSync(
    rex,
    `#!/bin/sh\necho '{"sessions":[{"session_id":"session:sdk-lane","label":"sdk"},{"session_id":"session:web-lane","label":"web"}]}'\n`,
  )
  chmodSync(rex, 0o755)
  const allowlist = join(dir, 'agy-nudge.json')
  if (lanes !== undefined) writeFileSync(allowlist, JSON.stringify({ lanes }))
  Object.assign(process.env, {
    PI_AGY_HOME: dir,
    PI_AGY_COMMAND: process.execPath,
    PI_CODING_AGENT_DIR: dir,
    REX_SESSION: 'session:sdk-lane',
    REX_BIN_DIR: join(dir, 'bin'),
  })
  const handlers = new Map()
  extension({
    registerTool() {},
    registerProvider() {},
    registerCommand() {},
    on(name, handler) {
      handlers.set(name, handler)
    },
  })
  const ctx = {
    sessionManager: { getSessionId: () => 'nudge-session' },
    hasUI: false,
    model: { provider, id: 'gemini-4-neon' },
  }
  t.after(async () => {
    await handlers.get('session_shutdown')({}, ctx)
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const settle = (messages, overrides) =>
    handlers.get('agent_before_settle')(event(messages, overrides), ctx)
  const log = () => {
    const path = join(dir, 'nudge.log')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []
  }
  return { settle, log, allowlist }
}

const nudged = (result) =>
  result !== undefined &&
  result.continue === true &&
  result.entries.length === 1 &&
  result.entries[0].type === 'custom_message' &&
  result.entries[0].customType === 'agy-nudge' &&
  result.entries[0].content === NUDGE &&
  result.entries[0].display === true

const CASES = [
  {
    name: 'a promised next step',
    messages: [user('go'), reply(PROMISE)],
    nudge: true,
  },
  {
    name: 'an "I will" promise after a tool error',
    messages: [user('go'), toolCall('Running it.'), reply('The build failed. I will rerun it with the cache cleared.')],
    nudge: true,
  },
  { name: 'a question', messages: [user('go'), reply(QUESTION)] },
  {
    name: 'a decision request without a question mark',
    messages: [user('go'), reply('Next: the deploy. Please confirm the window before I start.')],
  },
  { name: 'a finished answer', messages: [user('go'), reply(DONE)] },
  { name: 'a tool-call stop', messages: [user('go'), toolCall(PROMISE)] },
  {
    name: 'an error',
    messages: [user('go'), reply(PROMISE, { stopReason: 'error' })],
    overrides: { outcome: 'error' },
  },
  {
    name: 'an abort',
    messages: [user('go'), reply(PROMISE, { stopReason: 'aborted' })],
    overrides: { outcome: 'aborted' },
  },
  {
    name: 'another provider',
    messages: [user('go'), reply(PROMISE, { provider: 'anthropic', api: 'anthropic-messages' })],
  },
  {
    name: 'a reply already nudged',
    messages: [user('go'), reply(PROMISE), nudge(), reply(PROMISE)],
  },
  {
    name: 'a queued user message',
    messages: [user('go'), reply(PROMISE)],
    overrides: { context: { contextMessages: [user('go'), reply(PROMISE)], pendingMessages: [user('stop')] } },
  },
]

for (const c of CASES) {
  test(`keep-going nudge ${c.nudge ? 'fires on' : 'skips'} ${c.name}`, async (t) => {
    const { settle, log } = lane(t)
    const result = await settle(c.messages, c.overrides)
    assert.equal(nudged(result), c.nudge === true)
    if (!c.nudge) assert.equal(result, undefined)
    assert.equal(log().length, c.nudge ? 1 : 0)
  })
}

test('keep-going nudge fires at most once per user or peer prompt', async (t) => {
  const { settle, log } = lane(t)
  const first = [user('go'), reply(PROMISE)]
  assert.ok(nudged(await settle(first)))
  const afterNudge = [...first, nudge(), reply(PROMISE)]
  assert.equal(await settle(afterNudge), undefined)
  assert.ok(nudged(await settle([...afterNudge, user('continue'), reply(PROMISE)])))
  assert.ok(nudged(await settle([...afterNudge, peer('status?'), reply(PROMISE)])))
  assert.equal(log().length, 3)
  assert.match(log()[0], /nudge lane=sdk/)
})

test('keep-going nudge is off outside the allowlist, for workers, and under PI_AGY_NUDGE=0', async (t) => {
  const { settle, allowlist } = lane(t, ['web'])
  const messages = [user('go'), reply(PROMISE)]
  assert.equal(await settle(messages), undefined)
  // The allowlist is re-read on every check.
  writeFileSync(allowlist, JSON.stringify({ lanes: ['web', 'sdk'] }))
  assert.ok(nudged(await settle(messages)))
  rmSync(allowlist)
  assert.equal(await settle(messages), undefined)
  writeFileSync(allowlist, JSON.stringify({ lanes: ['sdk'] }))
  for (const [key, value] of [
    ['PI_REX_WORKER_ID', 'w1'],
    ['PI_AGENT_ID', 'w1'],
    ['PI_SUBAGENT_DEPTH', '1'],
    ['PI_AGY_NUDGE', '0'],
  ]) {
    process.env[key] = value
    assert.equal(await settle(messages), undefined, key)
    delete process.env[key]
  }
  process.env.REX_SESSION = 'session:web-lane'
  assert.equal(await settle(messages), undefined)
  delete process.env.REX_SESSION
  assert.equal(await settle(messages), undefined)
})
