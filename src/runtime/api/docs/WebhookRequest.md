
# WebhookRequest


## Properties

Name | Type
------------ | -------------
`url` | string
`events` | Array&lt;string&gt;
`collections` | Array&lt;string&gt;
`active` | boolean
`includeDocuments` | boolean

## Example

```typescript
import type { WebhookRequest } from ''

// TODO: Update the object below with actual values
const example = {
  "url": null,
  "events": null,
  "collections": null,
  "active": null,
  "includeDocuments": null,
} satisfies WebhookRequest

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as WebhookRequest
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


