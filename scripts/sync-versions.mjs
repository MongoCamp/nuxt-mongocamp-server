// Copies the version of the main package (@sfxcode/nuxt-mongocamp-server) to the workspace packages that are released with it.
// `--commit` also writes the release commit and tag of changelogen (run with `changelogen --release --no-commit --no-tag` before).
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const read = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
export const syncedPackages = ['packages/server-core/package.json', 'apps/server/package.json', 'docs/package.json']

const { version } = read('package.json')
for (const path of syncedPackages) {
  const manifest = read(path)
  if (manifest.version !== version) {
    manifest.version = version
    writeFileSync(new URL(`../${path}`, import.meta.url), `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(`${manifest.name}: ${version}`)
  }
}

if (process.argv.includes('--commit')) {
  const git = (...args) => execFileSync('git', args, { stdio: 'inherit' })
  git('add', 'package.json', 'CHANGELOG.md', ...syncedPackages)
  git('commit', '-m', `chore(release): v${version}`)
  git('tag', '-am', `v${version}`, `v${version}`)
}
