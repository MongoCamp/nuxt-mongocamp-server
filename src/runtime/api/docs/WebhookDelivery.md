
# WebhookDelivery


## Properties

Name | Type
------------ | -------------
`id` | string
`webhookId` | string
`event` | string
`collection` | string
`jobId` | string
`attempt` | number
`ok` | boolean
`status` | number
`error` | string
`durationMs` | number
`at` | Date

## Example

```typescript
import type { WebhookDelivery } from ''

// TODO: Update the object below with actual values
const example = {
  "id": null,
  "webhookId": null,
  "event": null,
  "collection": null,
  "jobId": null,
  "attempt": null,
  "ok": null,
  "status": null,
  "error": null,
  "durationMs": null,
  "at": null,
} satisfies WebhookDelivery

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as WebhookDelivery
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


