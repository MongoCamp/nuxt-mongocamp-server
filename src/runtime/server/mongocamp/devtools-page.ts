/** The page of the MongoCamp DevTools tab (2.10.0): plain HTML, no build step; it reads `…/snapshot` and `…/events`. */
export function devtoolsPage(base: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MongoCamp</title>
<style>
  :root { --bg: #ffffff; --fg: #1f2328; --muted: #656d76; --line: #d0d7de; --accent: #00684a; --chip: #eef6f2; --warn: #9a6700; --bad: #cf222e; }
  @media (prefers-color-scheme: dark) { :root { --bg: #151515; --fg: #e6edf3; --muted: #8d96a0; --line: #30363d; --accent: #3fb68b; --chip: #10261d; --warn: #d29922; --bad: #f85149; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 13px/1.5 ui-sans-serif, system-ui, sans-serif; background: var(--bg); color: var(--fg); }
  header { display: flex; gap: 4px; align-items: center; padding: 8px 16px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--bg); }
  header strong { margin-right: 12px; color: var(--accent); }
  button { font: inherit; color: var(--muted); background: none; border: 0; padding: 4px 10px; border-radius: 6px; cursor: pointer; }
  button[aria-selected="true"] { color: var(--fg); background: var(--chip); }
  main { padding: 16px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; vertical-align: top; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  th { color: var(--muted); font-weight: 500; }
  code { font: 12px ui-monospace, monospace; }
  .chip { display: inline-block; padding: 0 6px; margin: 0 4px 2px 0; border-radius: 4px; background: var(--chip); font-size: 12px; }
  .muted { color: var(--muted); }
  .warn { color: var(--warn); }
  .bad { color: var(--bad); }
  [hidden] { display: none; }
</style>
</head>
<body>
<header role="tablist">
  <strong>MongoCamp</strong>
  <button role="tab" data-tab="collections" aria-selected="true">Collections</button>
  <button role="tab" data-tab="configuration">Configuration</button>
  <button role="tab" data-tab="jobs">Jobs</button>
  <button role="tab" data-tab="migrations">Migrations</button>
  <button role="tab" data-tab="queue">Queue</button>
  <button role="tab" data-tab="events">Events</button>
  <span class="muted" style="margin-left:auto" id="state"></span>
</header>
<main>
  <section id="collections"></section>
  <section id="configuration" hidden></section>
  <section id="jobs" hidden></section>
  <section id="migrations" hidden></section>
  <section id="queue" hidden></section>
  <section id="events" hidden><table><thead><tr><th>Time</th><th>Event</th><th>Collection</th><th>User</th></tr></thead><tbody id="event-rows"></tbody></table></section>
</main>
<script>
const base = ${JSON.stringify(base)}
const text = value => String(value ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const chips = values => values.map(value => '<span class="chip">' + text(value) + '</span>').join('')
const table = (head, rows) => '<table><thead><tr>' + head.map(h => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>' + (rows.join('') || '<tr><td class="muted" colspan="' + head.length + '">none</td></tr>') + '</tbody></table>'

for (const tab of document.querySelectorAll('[role=tab]')) {
  tab.addEventListener('click', () => {
    for (const other of document.querySelectorAll('[role=tab]')) other.setAttribute('aria-selected', String(other === tab))
    for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== tab.dataset.tab
  })
}

function behaviours(c) {
  return ['timestamps', 'owner', 'tenant', 'softDelete', 'versioned', 'audit', 'search', 'drafts'].filter(name => c[name] !== undefined)
}

function access(c) {
  if (!c.access) return '<span class="muted">grants only</span>'
  return Object.entries(c.access).filter(([key]) => key !== 'adminBypass').map(([op, rule]) => '<span class="chip">' + op + ': ' + text(rule.kind === 'roles' ? rule.roles.join(', ') : rule.kind) + '</span>').join('')
}

function sync(c) {
  const parts = []
  if (c.validatorSync) {
    parts.push('validator ' + text(c.validatorSync.action) + (c.validatorSync.warnings.length > 0 ? ' <span class="warn">' + text(c.validatorSync.warnings.join('; ')) + '</span>' : ''))
  }
  if (c.indexSync) {
    const s = c.indexSync
    const counts = ['created', 'replaced', 'dropped'].filter(k => s[k].length > 0).map(k => k + ' ' + s[k].length)
    parts.push('indexes ' + (counts.join(', ') || 'in sync') + (s.failed.length > 0 ? ' <span class="bad">failed ' + text(s.failed.map(f => f.name).join(', ')) + '</span>' : ''))
  }
  return parts.map(part => '<div>' + part + '</div>').join('') || '<span class="muted">—</span>'
}

async function load() {
  const snapshot = await (await fetch(base + '/snapshot')).json()
  document.getElementById('collections').innerHTML = table(['Collection', 'Validation', 'Behaviours', 'Access', 'Fields', 'Refs / views', 'Sync'], snapshot.collections.map(c =>
    '<tr><td><strong>' + text(c.name) + '</strong><div class="muted"><code>' + text(c.database) + '</code> ' + text(c.source ?? '') + '</div></td>'
    + '<td class="' + (c.validation === 'warn' ? 'warn' : '') + '">' + text(c.validation) + '</td>'
    + '<td>' + chips(behaviours(c)) + '</td>'
    + '<td>' + access(c) + '</td>'
    + '<td>' + chips(c.fieldRules.map(f => f.path + (f.read ? ' r' : '') + (f.write ? ' w' : ''))) + chips(c.protectedFields.map(p => p + ' protected')) + '</td>'
    + '<td>' + chips(c.refs.map(r => r.field + ' → ' + r.collection)) + chips((c.views ?? []).map(v => 'view ' + v.name)) + '</td>'
    + '<td>' + sync(c) + '</td></tr>'))
  document.getElementById('configuration').innerHTML = table(['Key', 'Value', 'Source'], snapshot.configuration.map(e =>
    '<tr><td><code>' + text(e.key) + '</code>' + (e.needsRestartForActivation ? ' <span class="muted">restart</span>' : '') + '</td><td><code>' + text(JSON.stringify(e.value)) + '</code></td>'
    + '<td class="' + (e.isDefault ? 'muted' : '') + '">' + text(e.source) + (e.isDefault ? '' : ' (changed)') + '</td></tr>'))
  document.getElementById('jobs').innerHTML = table(['Job', 'Schedule', 'Last run', 'Next run'], snapshot.jobs.map(j =>
    '<tr><td><strong>' + text(j.name) + '</strong> <span class="muted">' + text(j.group) + '</span><div class="muted"><code>' + text(j.jobClassName) + '</code></div></td>'
    + '<td><code>' + text(j.cronExpression) + '</code></td><td>' + text(j.lastScheduledFireTime ?? '—') + '</td><td>' + text(j.nextScheduledFireTime ?? '—') + '</td></tr>'))
  document.getElementById('migrations').innerHTML = table(['Migration', 'State', 'Finished', 'Duration'], snapshot.migrations.map(m =>
    '<tr><td><strong>' + text(m.id) + '</strong>' + (m.description ? '<div class="muted">' + text(m.description) + '</div>' : '') + '</td>'
    + '<td class="' + (m.state === 'failed' ? 'bad' : m.state === 'applied' ? '' : 'warn') + '">' + text(m.state) + (m.record && m.record.error ? '<div>' + text(m.record.error) + '</div>' : '') + '</td>'
    + '<td>' + text(m.record?.finishedAt ?? '—') + '</td><td>' + text(m.record?.durationMs !== undefined ? m.record.durationMs + ' ms' : '—') + '</td></tr>'))
  const queueRow = q => '<tr><td><strong>' + text(q.name) + '</strong>' + (q.key ? ' <span class="muted">' + text(q.key) + '</span>' : '') + '</td>'
    + '<td class="' + (q.state === 'failed' ? 'bad' : q.state === 'done' ? 'muted' : 'warn') + '">' + text(q.state) + (q.lastError ? '<div>' + text(q.lastError) + '</div>' : '') + '</td>'
    + '<td>' + text(q.attempts + ' / ' + q.maxAttempts) + '</td><td>' + text(q.runAt) + '</td></tr>'
  const counts = snapshot.queue.counts
  document.getElementById('queue').innerHTML = '<p>' + chips(['pending ' + counts.pending, 'running ' + counts.running, 'done ' + counts.done, 'failed ' + counts.failed]) + '</p>'
    + '<h3>Failed</h3>' + table(['Job', 'State', 'Attempts', 'Run at'], snapshot.queue.failed.map(queueRow))
    + '<h3>Latest</h3>' + table(['Job', 'State', 'Attempts', 'Run at'], snapshot.queue.latest.map(queueRow))
  document.getElementById('state').textContent = snapshot.collections.length + ' declared collections'
}

const rows = document.getElementById('event-rows')
const source = new EventSource(base + '/events')
source.onmessage = (message) => {
  const event = JSON.parse(message.data)
  rows.insertAdjacentHTML('afterbegin', '<tr><td class="muted">' + text(event.at.slice(11, 23)) + '</td><td><code>' + text(event.name) + '</code></td><td>' + text(event.collection ?? '') + '</td><td>' + text(event.user ?? '') + '</td></tr>')
  while (rows.children.length > 200) rows.lastElementChild.remove()
}

load().catch(error => { document.getElementById('state').innerHTML = '<span class="bad">' + text(error.message) + '</span>' })
</script>
</body>
</html>`
}
