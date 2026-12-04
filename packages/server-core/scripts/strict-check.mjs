// 3.0.0 (plan 12 phase 16): the strict flag `noPropertyAccessFromIndexSignature` for new code only. tsc reports the errors of every file
// a program imports, so the whole source is checked with tsconfig.strict.json and only the errors of the strict paths count.
import { execFileSync } from 'node:child_process'

/** Directories and files that are written for the strict flag from the start (new 3.x code goes here, older code when it is touched). */
export const StrictPaths = [
  'src/migrations/',
  'src/system/lock.ts',
  'src/http/routes.ts',
  'src/collections/hooks.ts',
  'src/auth/flows/',
  'src/auth/sessions.ts',
  'src/auth/oauth.ts',
  'src/auth/mfa.ts',
  'src/jobs/queue.ts',
  'src/events/webhooks.ts',
  'src/events/outbox.ts',
  'src/collections/embedding.ts',
  'src/mcp/',
]

let output = ''
try {
  execFileSync('tsc', ['-p', 'tsconfig.strict.json', '--noEmit', '--pretty', 'false'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}
catch (error) {
  output = `${error.stdout ?? ''}${error.stderr ?? ''}`
}
const errors = output.split('\n').filter(line => /error TS\d+/.test(line) && StrictPaths.some(path => line.startsWith(path)))
if (errors.length > 0) {
  console.error(`${errors.join('\n')}\n\n${errors.length} error(s) in the strict paths (noPropertyAccessFromIndexSignature)`)
  process.exit(1)
}
console.log(`strict paths ok (${StrictPaths.length} paths, noPropertyAccessFromIndexSignature)`)
