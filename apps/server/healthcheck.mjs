// The HEALTHCHECK of the images (2.11.0): the distroless images have no curl, so the runtime itself asks the readiness of the server.
// Exit 0 when /health/ready answers 200, 1 otherwise. Runs on Node, Bun and Deno (fetch, process.env/exit, Deno.env as fallback).
const env = globalThis.process?.env ?? globalThis.Deno?.env.toObject() ?? {}
const exit = code => (globalThis.process?.exit ?? globalThis.Deno.exit)(code)
const port = Number.parseInt(env.SERVER_PORT ?? '', 10) || 8080
try {
  const response = await fetch(`http://127.0.0.1:${port}/health/ready`, { signal: AbortSignal.timeout(4000) })
  exit(response.ok ? 0 : 1)
}
catch {
  exit(1)
}
