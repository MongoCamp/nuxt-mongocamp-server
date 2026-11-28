import { defineBuildConfig } from 'unbuild'

// the published package: one ESM file and one declaration file; the dependencies stay external
export default defineBuildConfig({
  entries: ['src/index'],
  outDir: 'dist',
  declaration: 'node16',
  clean: true,
  rollup: { emitCJS: false },
})
