import { defineBuildConfig } from 'unbuild'

// the published package: ESM files and declaration files (2.10.0: the test helpers and the command line `mongocamp` as more entries); the dependencies stay external
export default defineBuildConfig({
  entries: ['src/index', 'src/testing', { input: 'src/cli/index', name: 'cli' }],
  outDir: 'dist',
  declaration: 'node16',
  clean: true,
  rollup: { emitCJS: false },
})
