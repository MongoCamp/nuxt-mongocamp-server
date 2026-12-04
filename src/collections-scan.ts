import { basename, extname, join, relative } from 'node:path'

/**
 * Declared collections of a Nuxt application (2.3.0): every file of `server/<collectionsDir>/` (default `server/mongocamp/`, in the
 * application and its layers) exports a `defineMongocampCollection(...)` as default. The module registers them in the embedded server
 * (Nitro virtual module `#mongocamp/collections`) and types them for the client (`MongocampCollections`, keyed by the file name).
 */

export interface CollectionFile {
  /** The name of the file without extension: the key of the type map. */
  key: string
  /** The absolute path. */
  path: string
}

export const CollectionsVirtualModule = '#mongocamp/collections'
export const CollectionFilePattern = '*.{ts,mts,js,mjs}'

/** The directories of the declarations: `<serverDir>/<collectionsDir>` of the application and of every layer, the application first. */
export function collectionDirs(layers: ReadonlyArray<{ config: { rootDir: string, srcDir?: string, serverDir?: string } }>, collectionsDir: string): string[] {
  return [...new Set(layers.map(({ config }) => join(config.serverDir ?? join(config.srcDir ?? config.rootDir, 'server'), collectionsDir)))]
}

/**
 * The declaration files of the directories (`resolve` lists a directory, like `resolveFiles` of `@nuxt/kit`). A key that is declared in
 * the application and in a layer is the one of the application (the first directory), as with other files of layers.
 */
export async function scanCollections(dirs: string[], resolve: (dir: string) => Promise<string[]>): Promise<CollectionFile[]> {
  const files = new Map<string, CollectionFile>()
  for (const dir of dirs) {
    for (const path of (await resolve(dir)).sort()) {
      // 3.0.0: `_helpers.ts` and other `_`-prefixed files are helpers of the declarations, no declarations
      if (path.endsWith('.d.ts') || basename(path).startsWith('_')) {
        continue
      }
      const key = basename(path, extname(path))
      if (!files.has(key)) {
        files.set(key, { key, path })
      }
    }
  }
  return [...files.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** An import path without the extension of a TypeScript file, relative with `./` or `../`. */
function importPath(from: string, path: string): string {
  const withoutExtension = /\.m?ts$/.test(path) ? path.replace(/\.m?ts$/, '') : path
  const relativePath = relative(from, withoutExtension).split('\\').join('/')
  return relativePath.startsWith('.') ? relativePath : `./${relativePath}`
}

/** The Nitro virtual module `#mongocamp/collections`: the declarations with their key and source (relative to the root). */
export function collectionsServerTemplate(files: CollectionFile[], rootDir: string): string {
  const imports = files.map((file, index) => `import collection${index} from ${JSON.stringify(file.path)}`)
  const entries = files.map((file, index) => `  { key: ${JSON.stringify(file.key)}, source: ${JSON.stringify(relative(rootDir, file.path).split('\\').join('/'))}, definition: collection${index} },`)
  return [...imports, '', 'export const declarations = [', ...entries, ']', ''].join('\n')
}

/** The type map of the declared collections for the client and the server code: `MongocampCollections['orders']`. */
export function collectionsTypeTemplate(files: CollectionFile[], typesDir: string): string {
  const entries = (type: string) => files.map(file => `    ${JSON.stringify(file.key)}: ${type}<typeof import(${JSON.stringify(importPath(typesDir, file.path))}).default>`)
  return [
    'import type { ExpandedDocument, ExpandHead, ExpandPath, InferDocument, InferDocumentInput, InferRefs, InferViews } from \'@sfxcode/mongocamp-server-core\'',
    '',
    'declare global {',
    '  /** The documents of the declared collections (`server/mongocamp/<name>.ts`) as they are stored, by file name. */',
    '  interface MongocampCollections {',
    ...entries('InferDocument'),
    '  }',
    '  /** The documents of the declared collections as they are written (before the defaults of the schema), by file name. */',
    '  interface MongocampCollectionInputs {',
    ...entries('InferDocumentInput'),
    '  }',
    '  /** The references of the declared collections (2.4.0): field → target collection, for `expand`. */',
    '  interface MongocampCollectionRefs {',
    ...entries('InferRefs'),
    '  }',
    '  /** The views of the declared collections (2.10.0): name → params and result, for `view()`. */',
    '  interface MongocampCollectionViews {',
    ...entries('InferViews'),
    '  }',
    '  /** 3.0.0: a document of a declared collection in client and server code, `MongocampDocument<\'orders\'>`. */',
    '  type MongocampDocument<N extends keyof MongocampCollections & string> = MongocampCollections[N]',
    '  type MongocampRefsOf<N extends keyof MongocampCollections & string> = N extends keyof MongocampCollectionRefs ? MongocampCollectionRefs[N] : Record<never, never>',
    '  /** 3.0.0: a document with expanded references, `MongocampExpanded<\'orders\', \'customerId\'>` (as `find({ expand })` answers it). */',
    '  type MongocampExpanded<N extends keyof MongocampCollections & string, K extends ExpandPath<MongocampRefsOf<N>>> = ExpandedDocument<MongocampCollections[N], MongocampRefsOf<N>, ExpandHead<K, MongocampRefsOf<N>>, MongocampCollections>',
    '}',
    '',
    'export {}',
    '',
  ].join('\n')
}

/** The types of the virtual module for the server code. */
export const collectionsVirtualModuleTypes = [
  `declare module '${CollectionsVirtualModule}' {`,
  '  import type { MongocampCollectionDefinition } from \'@sfxcode/mongocamp-server-core\'',
  '  export const declarations: Array<{ key: string, source: string, definition: MongocampCollectionDefinition }>',
  '}',
  '',
].join('\n')

/**
 * Migrations and seeds (2.11.0): `server/<collectionsDir>/migrations/*.ts` and `server/<collectionsDir>/seeds/*.ts` (application and
 * layers). The scan of the declarations is not recursive (`*.ts`), so these subdirectories are outside it.
 */
export const MigrationsVirtualModule = '#mongocamp/migrations'
export const SeedsVirtualModule = '#mongocamp/seeds'
export const BucketsVirtualModule = '#mongocamp/buckets'
export const MigrationsSubdir = 'migrations'
export const SeedsSubdir = 'seeds'
export const BucketsSubdir = 'buckets'

/** The subdirectory of every directory of declarations. */
export function subDirs(dirs: string[], subdir: string): string[] {
  return dirs.map(dir => join(dir, subdir))
}

/** A virtual module with the default exports of the files as `export const <name> = [{ id, source, definition }]` (id: the file name). */
export function definitionsServerTemplate(files: CollectionFile[], rootDir: string, exportName: string): string {
  const imports = files.map((file, index) => `import definition${index} from ${JSON.stringify(file.path)}`)
  const entries = files.map((file, index) => `  { id: ${JSON.stringify(file.key)}, source: ${JSON.stringify(relative(rootDir, file.path).split('\\').join('/'))}, definition: definition${index} },`)
  return [...imports, '', `export const ${exportName} = [`, ...entries, ']', ''].join('\n')
}

/** The types of the virtual modules of migrations and seeds. */
export const definitionsVirtualModuleTypes = [
  `declare module '${MigrationsVirtualModule}' {`,
  '  import type { MigrationDefinition } from \'@sfxcode/mongocamp-server-core\'',
  '  export const migrations: Array<{ id: string, source: string, definition: MigrationDefinition }>',
  '}',
  `declare module '${BucketsVirtualModule}' {`,
  '  import type { MongocampBucketDefinition } from \'@sfxcode/mongocamp-server-core\'',
  '  export const buckets: Array<{ id: string, source: string, definition: MongocampBucketDefinition }>',
  '}',
  `declare module '${SeedsVirtualModule}' {`,
  '  import type { SeedDefinition } from \'@sfxcode/mongocamp-server-core\'',
  '  export const seeds: Array<{ id: string, source: string, definition: SeedDefinition }>',
  '}',
  '',
].join('\n')

/** The metadata types of the declared buckets (2.11.0, `server/mongocamp/buckets/<name>.ts`) for `useMongocampBucket(name)`. */
export function bucketsTypeTemplate(files: CollectionFile[], typesDir: string): string {
  return [
    'import type { InferBucketMetadata } from \'@sfxcode/mongocamp-server-core\'',
    '',
    'declare global {',
    '  /** The metadata of the files of the declared buckets, by file name. */',
    '  interface MongocampBuckets {',
    ...files.map(file => `    ${JSON.stringify(file.key)}: InferBucketMetadata<typeof import(${JSON.stringify(importPath(typesDir, file.path))}).default>`),
    '  }',
    '}',
    '',
    'export {}',
    '',
  ].join('\n')
}
