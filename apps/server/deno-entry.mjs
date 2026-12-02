// Entry of the Deno image (Dockerfile.deno), next to the built `server/index.mjs`.
// Deno's global BroadcastChannel is the web one, without the ref()/unref() of Node; @prometheus-io/client (the metrics
// of the core) calls unref() when it is imported. The shim must exist before the server is imported, hence the dynamic import.
if (typeof BroadcastChannel !== 'undefined' && typeof BroadcastChannel.prototype.unref !== 'function') {
  BroadcastChannel.prototype.unref = function () {
    return this
  }
  BroadcastChannel.prototype.ref = function () {
    return this
  }
}

await import('./server/index.mjs')
