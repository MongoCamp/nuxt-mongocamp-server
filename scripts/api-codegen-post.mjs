// Runs after `pnpm api-codegen`. 3.0.0: the generated client is type-checked like the code of the module. A few lines of openapi-generator
// (typescript-fetch) do not compile under the strict flags of a Nuxt app (noImplicitOverride, noUncheckedIndexedAccess), and the request
// type of an operation with two tags is exported twice; they are fixed here, deterministically, so `pnpm codegen:check` stays exact.
// Every fix names the text it expects: when the generator changes, the script fails instead of silently skipping a fix.
// (2.x added `// @ts-nocheck` to these files; 3.0.0 removed the deprecated alias `gnerateNewApiKeyForUser`.)
import { readFileSync, writeFileSync } from 'node:fs'

function fix(file, replacements) {
  const path = new URL(`../${file}`, import.meta.url)
  let text = readFileSync(path, 'utf8')
  for (const [from, to] of replacements) {
    if (text.includes(to)) {
      continue
    }
    if (!text.includes(from)) {
      throw new Error(`api-codegen-post: ${file} has no "${from}" any more, check the fix`)
    }
    text = text.split(from).join(to)
  }
  writeFileSync(path, text)
}

fix('src/runtime/api/runtime.ts', [
  // noImplicitOverride: `cause` is a member of Error
  ['constructor(public cause: Error, msg?: string)', 'constructor(public override cause: Error, msg?: string)'],
  // noUncheckedIndexedAccess: groups of a regular expression that matched
  ['decodeURIComponent(match[1])', 'decodeURIComponent(match[1]!)'],
  ['const name = match[1].toLowerCase();', 'const name = match[1]!.toLowerCase();'],
  [': match[3].trim());', ': match[3]!.trim());'],
])

// `listCollectionsByDatabase` has the tags Collection and Database: both APIs keep their method, the request type is exported once
fix('src/runtime/api/apis/index.ts', [
  ['export * from \'./CollectionApi\';\n', 'export * from \'./CollectionApi\';\nexport type { ListCollectionsByDatabaseRequest } from \'./CollectionApi\';\n'],
])
