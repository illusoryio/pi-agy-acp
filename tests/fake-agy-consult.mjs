// Scripted stand-in for headless `agy -p ... --output-format json`.
// $FAKE_CONSULT picks the behaviour: ok, badverdict, fail, denied, or hang.
// $FAKE_CONSULT_DELAY_MS delays the behaviour. argv and cwd go to $FAKE_CONSULT_LOG; hang writes its own and a grandchild's pid to $FAKE_CONSULT_PIDS.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
writeFileSync(
  process.env.FAKE_CONSULT_LOG,
  JSON.stringify({ args, cwd: process.cwd() }),
)
const verify = args.includes('--json-schema')
const result = (extra) =>
  process.stdout.write(
    JSON.stringify({ conversation_id: 'c1', status: 'SUCCESS', ...extra }),
  )

function behave() {
  switch (process.env.FAKE_CONSULT) {
    case 'ok':
      result({
        response: 'add() subtracts instead of adding.\n',
        ...(verify
          ? {
              structured_output: {
                verdict: 'FAIL',
                head: 'abc123',
                findings: [
                  {
                    severity: 'high',
                    file: 'calc.py',
                    line: 2,
                    failurePath: 'add(1, 2) returns -1',
                    smallestFix: 'return a + b',
                  },
                ],
              },
            }
          : {}),
      })
      break
    case 'badverdict':
      result({ response: 'looks fine', structured_output: { verdict: 'MAYBE' } })
      break
    case 'denied':
      process.stderr.write('jetski: no output produced — a tool required the "command" permission\n')
      result({ response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] })
      break
    case 'fail':
      process.stderr.write('error: not signed in\n')
      process.exit(3)
      break
    case 'hang': {
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
        stdio: 'ignore',
      })
      writeFileSync(
        process.env.FAKE_CONSULT_PIDS,
        JSON.stringify([process.pid, grandchild.pid]),
      )
      setInterval(() => {}, 60000)
      break
    }
  }
}

setTimeout(behave, Number(process.env.FAKE_CONSULT_DELAY_MS ?? 0))
