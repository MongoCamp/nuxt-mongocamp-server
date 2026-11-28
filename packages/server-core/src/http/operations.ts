import { addRoute, createRouter, findRoute } from 'rou3'
import { operations } from '../generated/operations'

/** The operation of the OpenAPI spec for a request (method and path), for the request events and the request logging. */

export interface OperationInfo {
  operationId: string
  tag: string
  summary: string
}

const router = createRouter<OperationInfo>()
for (const [method, path, operationId, tag, summary] of operations) {
  addRoute(router, method, path, { operationId, tag, summary })
}

export function findOperation(method: string, path: string): OperationInfo | undefined {
  return findRoute(router, method.toUpperCase(), path)?.data
}

/** The controller name of the Scala server: the first tag without slashes, words capitalized and joined (`Document` → `Document`). */
export function controllerName(tag: string): string {
  return tag.replaceAll('/', '').split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join('')
}
