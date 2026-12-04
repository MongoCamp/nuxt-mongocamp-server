/**
 * The generated client with the helpers of the module (2.6.0, `@sfxcode/nuxt-mongocamp-server/client`): every API class and model of
 * `/api`, `createMongocampApis` to build the 11 APIs on one configuration, and Long-safe JSON.
 */
export * from './api'
export type { MongocampApis, MongocampApisOptions } from './utils/createMongocampApis'
export { addMongocampMiddleware, createMongocampApis } from './utils/createMongocampApis'
export { keepLongsInJson, keepLongsMiddleware, parseJsonKeepingLongs } from './utils/keepLongs'
// 3.0.0: one error type for every call
export { isMongocampError, MongocampRequestError, mongocampErrorMiddleware } from './utils/requestError'
