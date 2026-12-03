
# BucketInformation


## Properties

Name | Type
------------ | -------------
`name` | string
`files` | number
`size` | number
`avgObjectSize` | number
`declared` | boolean
`referencedBy` | [Array&lt;BucketInformationReferencedByInner&gt;](BucketInformationReferencedByInner.md)

## Example

```typescript
import type { BucketInformation } from ''

// TODO: Update the object below with actual values
const example = {
  "name": null,
  "files": null,
  "size": null,
  "avgObjectSize": null,
  "declared": null,
  "referencedBy": null,
} satisfies BucketInformation

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as BucketInformation
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


