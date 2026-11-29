import type { MongoAggregateRequest } from '../api'
import { useMongocampApi } from './mongocampApi'
import { useRuntimeConfig } from '#app'

/**
 * The collection with the generated client, documents as the server sends them. For typed and decoded documents use
 * `useMongocampCollection(name)` (2.3.0).
 */
export function useMongocampApiCollection(collectionName: string) {
  const { documentApi, collectionApi } = useMongocampApi()
  const config = useRuntimeConfig()

  function insert(document: Record<string, unknown>) {
    return documentApi.insert({ collectionName, requestBody: document })
  }

  function insertMany(documents: Array<Record<string, unknown>>) {
    return documentApi.insertMany({ collectionName, requestBody: documents })
  }

  function update(documentId: string, document: Record<string, unknown>) {
    return documentApi.update({ collectionName, documentId, requestBody: document })
  }

  function updatePartial(documentId: string, document: Record<string, unknown>) {
    return documentApi.updateDocumentPartial({ collectionName, documentId, requestBody: document })
  }

  function remove(documentId: string) {
    return documentApi._delete({ collectionName, documentId })
  }

  function removeMany(query: Record<string, unknown>) {
    return documentApi.deleteMany({ collectionName, requestBody: query })
  }

  function aggregate(mongoAggregateRequest: MongoAggregateRequest, rowsPerPage: number = config.public.mongocamp?.paginationSize, page = 1) {
    return collectionApi.aggregate({ collectionName, mongoAggregateRequest, rowsPerPage, page })
  }

  function information(includeDetails = false) {
    return collectionApi.getCollectionInformation({ collectionName, includeDetails })
  }

  function schemaAnalysis() {
    return collectionApi.getSchemaAnalysis({ collectionName })
  }

  /** A `$jsonSchema` validator made of a sample of the documents (2.3.0), to start a declaration or the validator of the collection. */
  function suggestValidator(options: { sampleSize?: number, depth?: number, requiredThreshold?: number } = {}) {
    return collectionApi.getSuggestedValidator({ collectionName, ...options })
  }

  function distinct(field: string) {
    return collectionApi.distinct({ collectionName, field })
  }

  function clear() {
    return collectionApi.clearCollection({ collectionName })
  }

  return { insert, insertMany, update, updatePartial, remove, removeMany, aggregate, information, schemaAnalysis, suggestValidator, distinct, clear }
}
