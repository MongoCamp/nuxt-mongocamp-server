import type { ClientSession, Collection, Document } from 'mongodb'

/**
 * Sessions for the document service (2.10.0): a collection whose driver calls all run in one `ClientSession` (a transaction), without
 * changing the code that uses it (`readPage`, the import, the service). Every method below takes its options at the given position; the
 * session is added to them. Methods not listed are passed through unchanged (and must not be used inside a transaction).
 */
const OptionsPosition: Readonly<Record<string, number>> = {
  find: 1,
  findOne: 1,
  countDocuments: 1,
  aggregate: 1,
  distinct: 2,
  insertOne: 1,
  insertMany: 1,
  replaceOne: 2,
  updateOne: 2,
  updateMany: 2,
  deleteOne: 1,
  deleteMany: 1,
  findOneAndUpdate: 2,
  findOneAndReplace: 2,
  findOneAndDelete: 1,
  bulkWrite: 1,
}

/** The collection with every listed driver call in `session`. */
export function withSession<T extends Document>(collection: Collection<T>, session: ClientSession): Collection<T> {
  return new Proxy(collection, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown
      const position = typeof property === 'string' ? OptionsPosition[property] : undefined
      if (position === undefined || typeof value !== 'function') {
        return value
      }
      return (...args: unknown[]) => {
        const options = args[position]
        const withSessionArgs = [...args]
        // trailing undefined arguments are filled so the options land at their position
        while (withSessionArgs.length < position) {
          withSessionArgs.push(undefined)
        }
        withSessionArgs[position] = { ...(options !== null && typeof options === 'object' ? options : {}), session }
        return (value as (...parameters: unknown[]) => unknown).apply(target, withSessionArgs)
      }
    },
  })
}
