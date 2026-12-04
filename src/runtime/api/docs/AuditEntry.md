
# AuditEntry


## Properties

Name | Type
------------ | -------------
`id` | any
`collection` | string
`database` | string
`documentId` | any
`operation` | string
`user` | string
`actedBy` | string
`at` | { [key: string]: any; }
`before` | { [key: string]: any; }
`after` | { [key: string]: any; }
`summary` | { [key: string]: any; }
`expiresAt` | { [key: string]: any; }
`restoredFrom` | any

## Example

```typescript
import type { AuditEntry } from ''

// TODO: Update the object below with actual values
const example = {
  "id": null,
  "collection": null,
  "database": null,
  "documentId": null,
  "operation": null,
  "user": null,
  "actedBy": null,
  "at": null,
  "before": null,
  "after": null,
  "summary": null,
  "expiresAt": null,
  "restoredFrom": null,
} satisfies AuditEntry

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as AuditEntry
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


