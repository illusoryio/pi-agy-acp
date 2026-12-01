import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import extension from '../index.ts'

const fixture = fileURLToPath(new URL('./fake-agy-consult.mjs', import.meta.url))
const ENV_KEYS = [
  'HOME',
  'PATH',
  'PI_AGY_COMMAND',
  'PI_AGY_PROVIDER',
  'FAKE_CONSULT',
  'FAKE_CONSULT_LOG',
  'FAKE_CONSULT_PIDS',
  'FAKE_CONSULT_DELAY_MS',
]

function mount(t, behaviour = 'ok') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pi-consult-')))
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  const bin = join(root, 'bin')
  const work = join(root, 'work')
  mkdirSync(bin)
  mkdirSync(work)
  writeFileSync(
    join(bin, 'agy'),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixture)} "$@"\n`,
  )
  chmodSync(join(bin, 'agy'), 0o755)
  delete process.env.PI_AGY_COMMAND
  delete process.env.PI_AGY_PROVIDER
  Object.assign(process.env, {
    HOME: join(root, 'home'),
    PATH: `${bin}${delimiter}${saved.PATH}`,
    FAKE_CONSULT: behaviour,
    FAKE_CONSULT_LOG: join(root, 'argv.json'),
    FAKE_CONSULT_PIDS: join(root, 'pids.json'),
  })
  t.after(() => {
    for (const key of ENV_KEYS) {
      delete process.env[key]
      if (saved[key] !== undefined) process.env[key] = saved[key]
    }
    rmSync(root, { recursive: true, force: true })
  })
  const registered = { tools: new Map(), providers: [], commands: [] }
  const handlers = new Map()
  const messages = []
  extension({
    registerTool(definition) {
      registered.tools.set(definition.name, definition)
    },
    registerProvider(name) {
      registered.providers.push(name)
    },
    registerCommand(name) {
      registered.commands.push(name)
    },
    on(event, handler) {
      handlers.set(event, handler)
    },
    sendMessage(message, options) {
      messages.push({ message, options })
    },
  })
  const tool = registered.tools.get('agy_consult')
  const call = (params, signal) =>
    tool.execute('call-1', params, signal, undefined, { cwd: work })
  const readJson = (name) =>
    existsSync(join(root, name))
      ? JSON.parse(readFileSync(join(root, name), 'utf8'))
      : undefined
  const invocation = () => readJson('argv.json')
  const pids = () => readJson('pids.json')
  const shutdown = () => handlers.get('session_shutdown')({ reason: 'quit' }, {})
  return { registered, call, invocation, pids, work, messages, shutdown }
}

const flag = (args, name) => args[args.indexOf(name) + 1]

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(check, ms = 5000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail('condition not met in time')
}

test('the antigravity-acp provider and its command stay unregistered by default; agy_consult registers', (t) => {
  const { registered } = mount(t)
  assert.deepEqual(registered.providers, [])
  assert.deepEqual(registered.commands, [])
  assert.deepEqual([...registered.tools.keys()], ['agy_consult'])
})

test('PI_AGY_PROVIDER=1 opts back into the provider', (t) => {
  process.env.PI_AGY_PROVIDER = '1'
  const home = mkdtempSync(join(tmpdir(), 'pi-consult-home-'))
  const savedHome = process.env.PI_AGY_HOME
  process.env.PI_AGY_HOME = home
  t.after(() => {
    delete process.env.PI_AGY_PROVIDER
    delete process.env.PI_AGY_HOME
    if (savedHome !== undefined) process.env.PI_AGY_HOME = savedHome
    rmSync(home, { recursive: true, force: true })
  })
  const providers = []
  extension({
    registerTool() {},
    registerProvider(name) {
      providers.push(name)
    },
    registerCommand() {},
    on() {},
  })
  assert.deepEqual(providers, ['antigravity-acp'])
})

test('advise runs agy headless in plan mode and sandbox in cwd, without a schema', async (t) => {
  const { call, invocation, work } = mount(t)
  const result = await call({ task: '/usage is add() right?', mode: 'advise' })
  const { args, cwd } = invocation()
  assert.equal(cwd, work)
  assert.equal(args[0], '-p')
  assert.match(args[1], /read-only advisor[\s\S]*Task:\n\/usage is add\(\) right\?$/)
  assert.equal(flag(args, '--mode'), 'plan')
  assert.ok(args.includes('--sandbox'))
  assert.equal(flag(args, '--output-format'), 'json')
  assert.equal(flag(args, '--effort'), 'high')
  assert.equal(flag(args, '--add-dir'), work)
  for (const absent of [
    '--json-schema',
    '--disable-slash-commands',
    '--dangerously-skip-permissions',
    '--gemini-dir',
  ])
    assert.ok(!args.includes(absent), absent)
  assert.equal(result.content[0].text, 'add() subtracts instead of adding.')
  assert.equal(result.details.verdict, undefined)
})

test('verify passes the verdict schema and returns the parsed verdict', async (t) => {
  const { call, invocation, work } = mount(t)
  mkdirSync(join(work, 'sub'))
  const result = await call({ task: 'verify PR', mode: 'verify', cwd: 'sub', effort: 'low' })
  const { args, cwd } = invocation()
  assert.equal(cwd, join(work, 'sub'))
  assert.equal(flag(args, '--effort'), 'low')
  const schema = JSON.parse(flag(args, '--json-schema'))
  assert.deepEqual(schema.properties.verdict.enum, ['PASS', 'PARTIAL', 'FAIL'])
  assert.deepEqual(schema.required, ['verdict', 'findings'])
  assert.equal(result.details.verdict.verdict, 'FAIL')
  assert.equal(result.details.verdict.findings[0].smallestFix, 'return a + b')
  assert.match(result.content[0].text, /Verdict:\n\{\n  "verdict": "FAIL"/)
})

test('verify without a valid verdict object is a tool error', async (t) => {
  const { call } = mount(t, 'badverdict')
  await assert.rejects(call({ task: 'x', mode: 'verify' }), /no valid verdict object/)
})

test('an empty answer is a tool error that names the denied action', async (t) => {
  const { call } = mount(t, 'denied')
  await assert.rejects(
    call({ task: 'x', mode: 'advise' }),
    /produced no answer: jetski: no output produced/,
  )
})

test('a non-zero agy exit is a tool error carrying stderr', async (t) => {
  const { call } = mount(t, 'fail')
  await assert.rejects(
    call({ task: 'x', mode: 'advise' }),
    /exited with code 3: error: not signed in/,
  )
})

test('the timeout kills agy and its child processes', async (t) => {
  const { call, pids } = mount(t, 'hang')
  const pending = call({ task: 'x', mode: 'advise', timeoutSec: 1 })
  const [agy, grandchild] = await waitFor(pids)
  await assert.rejects(pending, /timed out after 1s/)
  await waitFor(() => !alive(agy) && !alive(grandchild))
})

test('a background verify returns at once and the verdict arrives as a follow-up message', async (t) => {
  const { call, invocation, messages } = mount(t)
  process.env.FAKE_CONSULT_DELAY_MS = '500'
  const controller = new AbortController()
  const started = await call(
    { task: 'verify PR', mode: 'verify', background: true },
    controller.signal,
  )
  controller.abort()
  const id = started.details.id
  assert.match(
    started.content[0].text,
    new RegExp(`^agy_consult ${id} started in the background \\(verify, effort high, timeout 600s\\)`),
  )
  await waitFor(() => invocation())
  assert.equal(messages.length, 0)
  const [{ message, options }] = await waitFor(() => messages.length > 0 && messages)
  assert.deepEqual(options, { triggerTurn: true, deliverAs: 'followUp' })
  assert.equal(message.customType, 'agy-consult-result')
  assert.equal(message.display, true)
  assert.match(message.content, new RegExp(`^agy_consult ${id} \\(verify\\) finished after \\d+s\n`))
  assert.match(message.content, /Verdict:\n\{\n  "verdict": "FAIL"/)
  assert.equal(message.details.id, id)
  assert.equal(message.details.mode, 'verify')
  assert.equal(message.details.verdict.findings[0].smallestFix, 'return a + b')
})

test('a background agy failure arrives as an error message', async (t) => {
  const { call, messages } = mount(t, 'fail')
  const started = await call({ task: 'x', mode: 'advise', background: true })
  const [{ message }] = await waitFor(() => messages.length > 0 && messages)
  assert.match(
    message.content,
    new RegExp(`^agy_consult ${started.details.id} \\(advise\\) failed after \\d+s: .*exited with code 3: error: not signed in`),
  )
  assert.match(message.details.error, /exited with code 3/)
})

test('session shutdown kills a running background consult without a message', async (t) => {
  const { call, pids, messages, shutdown } = mount(t, 'hang')
  await call({ task: 'x', mode: 'advise', background: true })
  const [agy, grandchild] = await waitFor(pids)
  await shutdown()
  await waitFor(() => !alive(agy) && !alive(grandchild))
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(messages.length, 0)
})

test('the abort signal kills agy and its child processes', async (t) => {
  const { call, pids } = mount(t, 'hang')
  const controller = new AbortController()
  const pending = call({ task: 'x', mode: 'advise' }, controller.signal)
  const [agy, grandchild] = await waitFor(pids)
  controller.abort()
  await assert.rejects(pending, /aborted/)
  await waitFor(() => !alive(agy) && !alive(grandchild))
})
