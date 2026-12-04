import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { Document } from 'mongodb'
import { z } from 'zod'
import type { AuthorizedUser } from '../auth/model'
import { decodeAnyObject } from '../bson/json'
import { convertFields } from '../bson/request'
import { documentToJson } from '../bson/response'
import { declarationInfo } from '../collections/declaration-info'
import { validatorOf } from '../collections/mongo-jsonschema'
import { collectionNames } from '../collections/names'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { checkPipeline, toBsonPipeline } from '../documents/pipeline-guard'
import type { PipelineStage } from '../documents/pipeline-guard'
import { secretFieldsOf, withoutSecrets } from '../documents/secrets'
import type { MongocampFeature } from '../features'
import { MongocampError } from '../http/errors'
import { filterOptions } from '../http/input'
import { filterParameter } from '../lucene'

/**
 * An MCP endpoint (3.2.0, plan 12 phase 34): `POST /mcp` speaks the Model Context Protocol (Streamable HTTP, stateless, JSON answers), so
 * an AI client (Claude Code, Claude Desktop, ...) works with the data of the server:
 *
 *   await server.use(mcp())                 // read tools; mcp({ write: true }) adds insert and update
 *   claude mcp add --transport http mongocamp https://host/api/mongocamp-server/mcp --header "X-AUTH-APIKEY: …"
 *
 * Every request authenticates like any other (token, api key, Basic auth); the tools act as that user through the document service, so
 * grants, read scopes, access rules, field rules, secrets, the operator guard and the limits apply as in the REST API. Answers are capped
 * (`MCP_MAX_ROWS` documents, `MCP_MAX_BYTES` of text).
 */

export interface McpOptions {
  /** Adds the tools `insert` and `update` (default false: read only). */
  write?: boolean
}

export const McpPath = '/mcp'

interface ToolAnswer {
  [key: string]: unknown
  content: Array<{ type: 'text', text: string }>
  isError?: boolean
}

function text(value: unknown, maxBytes: number): ToolAnswer {
  let body = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (Buffer.byteLength(body) > maxBytes) {
    body = `${Buffer.from(body).subarray(0, maxBytes).toString('utf8')}\n… (cut at ${maxBytes} bytes: ask for fewer documents or fields)`
  }
  return { content: [{ type: 'text', text: body }] }
}

function failure(error: unknown): ToolAnswer {
  const message = error instanceof MongocampError
    ? `${error.status}: ${error.message}${error.issues !== undefined ? ` ${JSON.stringify(error.issues)}` : ''}`
    : error instanceof Error ? error.message : String(error)
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** The MCP server of one request: the tools act as `user`. */
export function createMcpServer(context: MongocampContext, user: AuthorizedUser, options: McpOptions): McpServer {
  const { documents, config, database } = context
  const maxRows = () => Math.max(1, context.config.number(ConfigKeys.McpMaxRows))
  const maxBytes = () => Math.max(1000, context.config.number(ConfigKeys.McpMaxBytes))
  const answer = async (work: () => Promise<unknown>): Promise<ToolAnswer> => {
    try {
      return text(await work(), maxBytes())
    }
    catch (error) {
      return failure(error)
    }
  }
  const json = (collection: string, rows: Document[]) => rows.map(row => withoutSecrets(documentToJson(row, 'relaxed'), secretFieldsOf(database, collection)))
  const lucene = (collection: string, filter: string | undefined) => convertFields(filterParameter(filter, filterOptions(new URLSearchParams(), config, context.collections.refFields(context, collection))))
  const declared = context.collections.all().map(entry => entry.definition.name)

  const server = new McpServer({ name: 'mongocamp', version: context.version.version }, {
    instructions: 'MongoDB collections of a MongoCamp server, with the rights of the logged in user. Filters are Lucene queries '
      + '(status:open AND qty:[1 TO 5]); documents are relaxed Extended JSON. Call describe_collection before writing.',
  })

  server.registerTool('list_collections', {
    description: 'The collections this user may read, with the declared ones (schema, behaviours) marked.',
    inputSchema: {},
  }, () => answer(async () => {
    const names = (await collectionNames(database.db())).filter(name => user.canRead(name))
    return names.map(name => ({ name, declared: declared.includes(name), write: user.canWrite(name) }))
  }))

  server.registerTool('describe_collection', {
    description: `The schema (JSON Schema of the declaration), behaviours, references, indexes and field rules of a collection.${declared.length > 0 ? ` Declared: ${declared.join(', ')}.` : ''}`,
    inputSchema: { collection: z.string().describe('The name of the collection') },
  }, ({ collection }) => answer(async () => {
    context.auth.requireRight(user, collection, 'read')
    const entry = context.collections.resolve(context, collection)
    if (entry === undefined) {
      const [sample] = await documents.page(user, collection, { filter: {}, sort: {}, projection: {} }, { rowsPerPage: 1, page: 1 }, 'none')
        .then(page => page.documents)
      return { collection, declared: false, sample: sample === undefined ? null : json(collection, [sample])[0] }
    }
    const hidden = await documents.hidden(user, collection)
    return { ...declarationInfo(entry, context.collections.referencesTo(context, entry)), jsonSchema: validatorOf(entry.definition).jsonSchema ?? null, hiddenForYou: hidden }
  }))

  server.registerTool('find', {
    description: 'Documents of a collection: a Lucene filter, sort (field or -field), projection, a page of at most MCP_MAX_ROWS.',
    inputSchema: {
      collection: z.string(),
      filter: z.string().optional().describe('Lucene, e.g. status:open AND qty:[1 TO 5]'),
      sort: z.array(z.string()).optional().describe('e.g. ["-createdAt"]'),
      projection: z.array(z.string()).optional(),
      expand: z.array(z.string()).optional().describe('declared references to expand'),
      rows: z.number().int().min(1).optional(),
      page: z.number().int().min(1).optional(),
    },
  }, input => answer(async () => {
    const sort = Object.fromEntries((input.sort ?? []).map(field => field.startsWith('-') ? [field.slice(1), -1] : [field, 1]))
    const projection = Object.fromEntries((input.projection ?? []).map(field => [field, 1]))
    const result = await documents.page(user, input.collection, { filter: lucene(input.collection, input.filter), sort, projection }, { rowsPerPage: Math.min(input.rows ?? 20, maxRows()), page: input.page ?? 1 }, 'exact', {
      operation: 'search',
      ...(input.expand !== undefined && input.expand.length > 0 ? { expand: input.expand } : {}),
    })
    return { count: result.info.allCount, page: input.page ?? 1, documents: json(input.collection, result.documents) }
  }))

  server.registerTool('get', {
    description: 'One document by its id.',
    inputSchema: { collection: z.string(), id: z.string() },
  }, ({ collection, id }) => answer(async () => {
    const document = await documents.get(user, collection, id)
    if (document === null) {
      throw MongocampError.notFound('could not find document')
    }
    return json(collection, [document])[0]
  }))

  server.registerTool('count', {
    description: 'The number of documents of a Lucene filter.',
    inputSchema: { collection: z.string(), filter: z.string().optional() },
  }, ({ collection, filter }) => answer(async () => ({ count: await documents.count(user, collection, lucene(collection, filter)) })))

  server.registerTool('aggregate', {
    description: 'An aggregation pipeline (MongoDB stages as objects, e.g. [{"$group": {"_id": "$status", "n": {"$sum": 1}}}]); the denied stages and operators of the server are refused, $lookup reads with the rules of the other collection.',
    inputSchema: { collection: z.string(), pipeline: z.array(z.record(z.string(), z.unknown())) },
  }, ({ collection, pipeline }) => answer(async () => {
    const stages: PipelineStage[] = pipeline.map((stage) => {
      const keys = Object.keys(stage)
      if (keys.length !== 1) {
        throw MongocampError.badRequest('every stage has one operator')
      }
      return { stage: keys[0]!, value: stage[keys[0]!] }
    })
    checkPipeline(user, collection, stages, config.list(ConfigKeys.AggregationStagesDenied))
    const secrets = secretFieldsOf(database, collection)
    const prefix = secrets.length > 0 ? [{ $unset: [...secrets] }] : []
    const result = await documents.aggregate(user, collection, prefix, toBsonPipeline(stages.map(stage => ({ ...stage, value: convertFields(decodeAnyObject({ v: stage.value }))['v'] })) as PipelineStage[]), false, { rowsPerPage: maxRows(), page: 1 }, 'none')
    return json(collection, result.documents)
  }))

  if (options.write === true) {
    server.registerTool('insert', {
      description: 'Inserts a document (validated by the declaration, behaviours apply).',
      inputSchema: { collection: z.string(), document: z.record(z.string(), z.unknown()) },
    }, ({ collection, document }) => answer(() => documents.insert(user, collection, convertFields(decodeAnyObject(document)))))

    server.registerTool('update', {
      description: 'Sets fields of a document by its id ({"status": "done"}); use version-aware updates only with the current document.',
      inputSchema: { collection: z.string(), id: z.string(), changes: z.record(z.string(), z.unknown()) },
    }, ({ collection, id, changes }) => answer(() => documents.update(user, collection, id, { $set: convertFields(decodeAnyObject(changes)) })))
  }
  return server
}

/** Answers an MCP request as the authenticated user (stateless: a server and a transport per request). */
export async function handleMcp(context: MongocampContext, request: Request, options: McpOptions): Promise<Response> {
  const user = await context.auth.authenticate(request)
  const server = createMcpServer(context, user, options)
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
  await server.connect(transport)
  try {
    return await transport.handleRequest(request)
  }
  finally {
    void server.close()
  }
}

/** The MCP endpoint `/mcp` (3.2.0): read tools, with `write: true` also insert and update. */
export function mcp(options: McpOptions = {}): MongocampFeature {
  return {
    name: 'mcp',
    setup: (context) => {
      context.mcp = options
      return () => {
        context.mcp = undefined
      }
    },
  }
}
