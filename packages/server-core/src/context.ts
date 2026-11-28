import type { AuthService } from './auth/service'
import type { ConfigStore } from './config/store'
import type { MongocampDatabase } from './database'

export interface VersionInfo {
  name: string
  version: string
  builtAt: Date
}

/** Everything a route needs. One instance per server. */
export interface MongocampContext {
  config: ConfigStore
  database: MongocampDatabase
  version: VersionInfo
  auth: AuthService
}
