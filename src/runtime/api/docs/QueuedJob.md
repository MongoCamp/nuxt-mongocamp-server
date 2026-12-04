
# QueuedJob

3.1.0, a job of the queue

## Properties

Name | Type
------------ | -------------
`id` | string
`name` | string
`payload` | any
`state` | string
`key` | string
`runAt` | Date
`attempts` | number
`maxAttempts` | number
`lastError` | string
`createdAt` | Date
`finishedAt` | Date

## Example

```typescript
import type { QueuedJob } from ''

// TODO: Update the object below with actual values
const example = {
  "id": null,
  "name": null,
  "payload": null,
  "state": null,
  "key": null,
  "runAt": null,
  "attempts": null,
  "maxAttempts": null,
  "lastError": null,
  "createdAt": null,
  "finishedAt": null,
} satisfies QueuedJob

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as QueuedJob
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


