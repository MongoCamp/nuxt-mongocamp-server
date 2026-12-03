import { defineBuildConfig } from 'unbuild'

// 2.10.0: one ESM file with the generated client and the helpers of the module runtime bundled in (they stay where they are); bson external
export default defineBuildConfig({
  entries: ['src/index'],
  outDir: 'dist',
  declaration: 'node16',
  clean: true,
  rollup: { emitCJS: false },
})
