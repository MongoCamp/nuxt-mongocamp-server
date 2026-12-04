
# Identity

3.0.0, a linked login of another provider (OAuth / OIDC)

## Properties

Name | Type
------------ | -------------
`provider` | string
`subject` | string
`email` | string

## Example

```typescript
import type { Identity } from ''

// TODO: Update the object below with actual values
const example = {
  "provider": null,
  "subject": null,
  "email": null,
} satisfies Identity

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as Identity
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


