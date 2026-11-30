// The typed hooks of the embedded server for the module's own runtime code in this repository; an application gets them from the module's
// type template `types/mongocamp-hooks.d.ts`. Not published.
import type { MongocampHooks } from '@sfxcode/mongocamp-server-core'

declare module 'nitro/types' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging
  interface NitroRuntimeHooks extends MongocampHooks {}
}
