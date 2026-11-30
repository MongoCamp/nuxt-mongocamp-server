import { reduceBson, reviveBson } from '../utils/bsonPayload'
import { definePayloadPlugin, definePayloadReducer, definePayloadReviver } from '#app'

/**
 * The BSON values of decoded documents in the payload of server side rendering (2.5.0): `useAsyncData(() => orders.find())` puts
 * `ObjectId`s, `Decimal128`s, ... into the payload, which devalue cannot write (before: a 500 of the page as soon as a document was found).
 * They travel as canonical Extended JSON and are values again in the browser. A payload plugin, so the reviver exists before the payload
 * is read.
 */
export default definePayloadPlugin(() => {
  definePayloadReducer('MongocampBson', reduceBson)
  definePayloadReviver('MongocampBson', reviveBson)
})
