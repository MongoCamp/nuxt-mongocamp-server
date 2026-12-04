
# CollectionDeclarationEmbedding

Embeddings (3.2.0), a vector field kept in sync with text fields through the job queue.

## Properties

Name | Type
------------ | -------------
`from` | Array&lt;string&gt;
`field` | string
`dimensions` | number
`readable` | boolean

## Example

```typescript
import type { CollectionDeclarationEmbedding } from ''

// TODO: Update the object below with actual values
const example = {
  "from": null,
  "field": null,
  "dimensions": null,
  "readable": null,
} satisfies CollectionDeclarationEmbedding

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as CollectionDeclarationEmbedding
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


