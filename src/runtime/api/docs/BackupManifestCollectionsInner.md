
# BackupManifestCollectionsInner


## Properties

Name | Type
------------ | -------------
`name` | string
`count` | number
`indexes` | Array&lt;{ [key: string]: any; }&gt;
`validator` | { [key: string]: any; }
`validationLevel` | string
`validationAction` | string

## Example

```typescript
import type { BackupManifestCollectionsInner } from ''

// TODO: Update the object below with actual values
const example = {
  "name": null,
  "count": null,
  "indexes": null,
  "validator": null,
  "validationLevel": null,
  "validationAction": null,
} satisfies BackupManifestCollectionsInner

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as BackupManifestCollectionsInner
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


