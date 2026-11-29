/**
 * The log of the server: `console` by default, any structured logger (evlog, consola, pino) through the option `logger`. The core never
 * depends on a logging library; a host adapts its logger to these three functions.
 */
export interface MongocampLogger {
  info: (message: string) => void
  warn: (message: string) => void
  error: (message: string, error?: unknown) => void
}

export const consoleLogger: MongocampLogger = {
  info: message => console.info(message),
  warn: message => console.warn(message),
  error: (message, error) => (error === undefined ? console.error(message) : console.error(message, error)),
}

/**
 * The wide event of one request, e.g. the request logger of evlog (`useLogger(event)`): anything with `set`. The server adds its fields under
 * the key `mongocamp` (`requestFields`), the host emits the event.
 */
export interface RequestLog {
  set: (fields: Record<string, unknown>) => void
}
