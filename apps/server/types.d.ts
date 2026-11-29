import type { MongocampHooks } from '@sfxcode/mongocamp-server-core'

// the hooks of the core for the Nitro plugins of this app
declare module 'nitro/types' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- the augmentation adds the hooks of the core
  interface NitroRuntimeHooks extends MongocampHooks {}
}

export {}
