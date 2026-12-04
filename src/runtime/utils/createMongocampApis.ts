import type { Configuration } from '../api'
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
}

/**
 * The 11 API classes of the generated client on one configuration (base path, credentials, middleware, fetch); public since 2.6.0
 * (`@sfxcode/nuxt-mongocamp-server/client`).
 */
export function createMongocampApis(configuration: Configuration, options: MongocampApisOptions = {}) {
  const apis = {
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
  // 3.0.0: every error answer is a MongocampRequestError (a ResponseError with the fields of the answer)
  const middleware = [...(options.keepLongs ? [keepLongsMiddleware] : []), mongocampErrorMiddleware]
  for (const key of Object.keys(apis) as (keyof typeof apis)[]) {
    (apis as Record<string, unknown>)[key] = apis[key].withMiddleware(...middleware)
  }
  return apis
}
