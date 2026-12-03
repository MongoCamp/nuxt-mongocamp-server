
# MigrationStatus


## Properties

Name | Type
------------ | -------------
`id` | string
`description` | string
`state` | string
`defined` | boolean
`reversible` | boolean
`record` | [MigrationRecord](MigrationRecord.md)

## Example

```typescript
import type { MigrationStatus } from ''

// TODO: Update the object below with actual values
const example = {
  "id": null,
  "description": null,
  "state": null,
  "defined": null,
  "reversible": null,
  "record": null,
} satisfies MigrationStatus

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as MigrationStatus
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


