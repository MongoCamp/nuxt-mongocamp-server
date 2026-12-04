
# PasswordlessLoginRequest

3.0.0, the token of the login link, or the address and the 6-digit code

## Properties

Name | Type
------------ | -------------
`token` | string
`email` | string
`code` | string

## Example

```typescript
import type { PasswordlessLoginRequest } from ''

// TODO: Update the object below with actual values
const example = {
  "token": null,
  "email": null,
  "code": null,
} satisfies PasswordlessLoginRequest

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as PasswordlessLoginRequest
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


