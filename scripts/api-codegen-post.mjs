// Runs after `pnpm api-codegen`: the generated client (openapi-generator, typescript-fetch) does not compile under the strict flags of a
// Nuxt app (noImplicitOverride, noUncheckedIndexedAccess) and re-exports the request type of an operation with two tags twice. The files
// stay as generated; they only get `// @ts-nocheck`, so `pnpm typecheck` reports the code of the module, and `pnpm codegen:check` stays exact.
import { readFileSync, writeFileSync } from 'node:fs'

const marker = '// @ts-nocheck generated code, see scripts/api-codegen-post.mjs\n'
for (const file of ['src/runtime/api/runtime.ts', 'src/runtime/api/apis/index.ts']) {
  const path = new URL(`../${file}`, import.meta.url)
  const text = readFileSync(path, 'utf8')
  if (!text.startsWith(marker)) {
    writeFileSync(path, marker + text)
  }
}

// 3.0.0: the deprecated alias `gnerateNewApiKeyForUser` (misspelled until 2.5, an alias since 2.6.0) is removed
