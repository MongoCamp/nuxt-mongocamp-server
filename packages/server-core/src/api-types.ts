import type { components } from './generated/openapi'

/**
 * The DTOs of the API, generated from `openapi/docs.yaml` (`pnpm api-types`, openapi-typescript, types only). Responses are checked
 * against them with `satisfies`, so a route that drifts from the contract does not compile.
 */
export type Schemas = components['schemas']
