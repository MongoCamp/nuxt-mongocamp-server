// Types the module's own runtime code needs when it is typechecked in this repository (`pnpm typecheck`); an application gets them from
// the module's type templates (`types/mongocamp-collections-virtual.d.ts`). Not published.
declare module '#mongocamp/collections' {
  import type { MongocampCollectionDefinition } from '@sfxcode/mongocamp-server-core'

  export const declarations: Array<{ key: string, source: string, definition: MongocampCollectionDefinition }>
}

// 2.11.0: the migrations and seeds of server/mongocamp/migrations/ and server/mongocamp/seeds/
declare module '#mongocamp/migrations' {
  import type { MigrationDefinition } from '@sfxcode/mongocamp-server-core'

  export const migrations: Array<{ id: string, source: string, definition: MigrationDefinition }>
}

declare module '#mongocamp/seeds' {
  import type { SeedDefinition } from '@sfxcode/mongocamp-server-core'

  export const seeds: Array<{ id: string, source: string, definition: SeedDefinition }>
}

declare module '#mongocamp/buckets' {
  import type { MongocampBucketDefinition } from '@sfxcode/mongocamp-server-core'

  export const buckets: Array<{ id: string, source: string, definition: MongocampBucketDefinition }>
}
