import type { H3 } from 'h3'
import type { MongocampContext } from '../context'
import { MongocampError } from '../http/errors'
import { handleMcp, McpPath } from '../mcp/server'

/** `/mcp` (3.2.0): the MCP endpoint once the feature `mcp()` is used, 404 before. */
export function registerMcpRoutes(app: H3, context: MongocampContext): void {
  const handle = async (request: Request): Promise<Response> => {
    if (context.mcp === undefined) {
      throw MongocampError.notFound('the MCP endpoint is off (server.use(mcp()))')
    }
    return handleMcp(context, request, context.mcp)
  }
  app.post(McpPath, event => handle(event.req))
  app.get(McpPath, event => handle(event.req))
  app.delete(McpPath, event => handle(event.req))
}
