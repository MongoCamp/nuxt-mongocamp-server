import type { Configuration, Middleware } from '../api'
import {
  AdminApi,
  ApplicationApi,
  AuthApi,
  BucketApi,
  CollectionApi,
  DatabaseApi,
  DocumentApi,
  FileApi,
  IndexApi,
  SystemApi,
  JobsApi,
} from '../api'
import { keepLongsMiddleware } from './keepLongs'
import { mongocampErrorMiddleware } from './requestError'

export interface MongocampApisOptions {
  /** JSON answers keep integers beyond 2^53 exact as `{ $numberLong }` (2.6.0, `keepLongsMiddleware`). */
  keepLongs?: boolean
  /**
   * 3.1.0: middleware for every API, after the middleware of the configuration and before the built-in ones (the error conversion), so a
   * `post` sees the raw error answers (a 401 → 403 rewrite, ...). Add more later with `addMongocampMiddleware`.
   */
  middleware?: Middleware[]
}

/** The 11 API classes of `createMongocampApis`. */
export type MongocampApis = ReturnType<typeof buildApis>

function buildApis(configuration: Configuration) {
  return {
    adminApi: new AdminApi(configuration),
    applicationApi: new ApplicationApi(configuration),
    authApi: new AuthApi(configuration),
    bucketApi: new BucketApi(configuration),
    collectionApi: new CollectionApi(configuration),
    databaseApi: new DatabaseApi(configuration),
    documentApi: new DocumentApi(configuration),
    fileApi: new FileApi(configuration),
    indexApi: new IndexApi(configuration),
    systemApi: new SystemApi(configuration),
    jobApi: new JobsApi(configuration),
  }
}

/** The shared middleware list of the APIs of one `createMongocampApis` call, and how many built-in ones sit at its end. */
const sharedLists = new WeakMap<object, { list: Middleware[], builtIn: number }>()

/**
 * The 11 API classes of the generated client on one configuration (base path, credentials, middleware, fetch); public since 2.6.0
 * (`@sfxcode/nuxt-mongocamp-server/client`). 3.1.0: the APIs share one middleware list again (as in 2.x), so middleware added with
 * `addMongocampMiddleware` (or the `middleware` option) applies to every API, not only to one.
 */
export function createMongocampApis(configuration: Configuration, options: MongocampApisOptions = {}): MongocampApis {
  const apis = buildApis(configuration)
  // 3.0.0: every error answer is a MongocampRequestError (a ResponseError with the fields of the answer)
  const builtIn = [...(options.keepLongs ? [keepLongsMiddleware] : []), mongocampErrorMiddleware]
  const list = [...configuration.middleware, ...(options.middleware ?? []), ...builtIn]
  for (const api of Object.values(apis)) {
    // `middleware` is private in the generated BaseAPI; one array for all APIs
    (api as unknown as { middleware: Middleware[] }).middleware = list
    sharedLists.set(api, { list, builtIn: builtIn.length })
  }
  sharedLists.set(apis, { list, builtIn: builtIn.length })
  return apis
}

/**
 * 3.1.0: adds middleware to every API of a `createMongocampApis` result (or of `useMongocampApi()`), before the built-in error conversion,
 * so a `post` sees the raw error answers. Also accepts one API of such a result. Answers a function that removes the middleware again.
 */
export function addMongocampMiddleware(apis: MongocampApis | MongocampApis[keyof MongocampApis], ...middleware: Middleware[]): () => void {
  const shared = sharedLists.get(apis)
  if (!shared) {
    throw new Error('[mongocamp] addMongocampMiddleware: the APIs were not created by createMongocampApis')
  }
  shared.list.splice(shared.list.length - shared.builtIn, 0, ...middleware)
  return () => {
    for (const entry of middleware) {
      const index = shared.list.indexOf(entry)
      if (index !== -1) {
        shared.list.splice(index, 1)
      }
    }
  }
}
