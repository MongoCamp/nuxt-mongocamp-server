
# Webhook

3.0.0, a webhook of document events

## Properties

Name | Type
------------ | -------------
`id` | string
`url` | string
`events` | Array&lt;string&gt;
`collections` | Array&lt;string&gt;
`active` | boolean
`includeDocuments` | boolean
`failures` | number
`disabledAt` | Date
`createdAt` | Date
`declared` | boolean
`secret` | string

## Example

```typescript
import type { Webhook } from ''

// TODO: Update the object below with actual values
const example = {
  "id": null,
  "url": null,
  "events": null,
  "collections": null,
  "active": null,
  "includeDocuments": null,
  "failures": null,
  "disabledAt": null,
  "createdAt": null,
  "declared": null,
  "secret": null,
} satisfies Webhook

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as Webhook
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


