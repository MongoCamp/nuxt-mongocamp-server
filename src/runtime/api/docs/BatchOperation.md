
# BatchOperation

One write: insert (document), replace (id, document), update (id, document: the fields to set, null removes one) or delete (id).

## Properties

Name | Type
------------ | -------------
`op` | string
`collection` | string
`id` | string
`document` | { [key: string]: any; }

## Example

```typescript
import type { BatchOperation } from ''

// TODO: Update the object below with actual values
const example = {
  "op": null,
  "collection": null,
  "id": null,
  "document": null,
} satisfies BatchOperation

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as BatchOperation
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


