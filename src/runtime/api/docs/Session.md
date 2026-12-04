
# Session

3.0.0, a login session with a refresh token (AUTH_SESSIONS)

## Properties

Name | Type
------------ | -------------
`id` | string
`createdAt` | Date
`lastUsedAt` | Date
`expiresAt` | Date
`userAgent` | string
`ip` | string
`current` | boolean

## Example

```typescript
import type { Session } from ''

// TODO: Update the object below with actual values
const example = {
  "id": null,
  "createdAt": null,
  "lastUsedAt": null,
  "expiresAt": null,
  "userAgent": null,
  "ip": null,
  "current": null,
} satisfies Session

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as Session
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


