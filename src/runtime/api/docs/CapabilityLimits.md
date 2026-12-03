
# CapabilityLimits


## Properties

Name | Type
------------ | -------------
`importMaxBytes` | number
`bodyMaxBytes` | number
`pagingMaxRows` | number
`exportMaxDocuments` | number
`gridfsUploadMaxBytes` | number
`grantDeniedStatus` | number
`rateLimitLogin` | string
`rateLimitRequests` | string

## Example

```typescript
import type { CapabilityLimits } from ''

// TODO: Update the object below with actual values
const example = {
  "importMaxBytes": null,
  "bodyMaxBytes": null,
  "pagingMaxRows": null,
  "exportMaxDocuments": null,
  "gridfsUploadMaxBytes": null,
  "grantDeniedStatus": null,
  "rateLimitLogin": null,
  "rateLimitRequests": null,
} satisfies CapabilityLimits

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as CapabilityLimits
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


