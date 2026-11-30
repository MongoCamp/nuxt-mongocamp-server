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

// 2.6.0: the operation id was misspelled (`gnerateNewApiKeyForUser`) until 2.5; the fixed name is generated, the old one stays as a
// deprecated alias of the generated class (removed in 3.0)
const aliasMarker = '// deprecated aliases, see scripts/api-codegen-post.mjs\n'
const alias = `${aliasMarker}/** @deprecated misspelled before 2.6.0, use {@link GenerateNewApiKeyForUserRequest} */
export type GnerateNewApiKeyForUserRequest = GenerateNewApiKeyForUserRequest

export interface AdminApi {
  /** @deprecated misspelled before 2.6.0, use {@link AdminApi.generateNewApiKeyForUser} */
  gnerateNewApiKeyForUser(requestParameters: GenerateNewApiKeyForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<JsonValueString>
  /** @deprecated misspelled before 2.6.0, use {@link AdminApi.generateNewApiKeyForUserRaw} */
  gnerateNewApiKeyForUserRaw(requestParameters: GenerateNewApiKeyForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<JsonValueString>>
}
AdminApi.prototype.gnerateNewApiKeyForUser = AdminApi.prototype.generateNewApiKeyForUser
AdminApi.prototype.gnerateNewApiKeyForUserRaw = AdminApi.prototype.generateNewApiKeyForUserRaw
`
const adminApi = new URL('../src/runtime/api/apis/AdminApi.ts', import.meta.url)
const adminText = readFileSync(adminApi, 'utf8')
if (!adminText.includes(aliasMarker)) {
  writeFileSync(adminApi, `${adminText}\n${alias}`)
}
