
# CollectionDeclarationIndexesInner


## Properties

Name | Type
------------ | -------------
`name` | string
`key` | { [key: string]: any; }
`unique` | boolean
`sparse` | boolean
`origin` | string
`partialFilterExpression` | { [key: string]: any; }
`partialFilterFrom` | string
`expireAfterSeconds` | number

## Example

```typescript
import type { CollectionDeclarationIndexesInner } from ''

// TODO: Update the object below with actual values
const example = {
  "name": null,
  "key": null,
  "unique": null,
  "sparse": null,
  "origin": null,
  "partialFilterExpression": null,
  "partialFilterFrom": null,
  "expireAfterSeconds": null,
} satisfies CollectionDeclarationIndexesInner

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as CollectionDeclarationIndexesInner
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


