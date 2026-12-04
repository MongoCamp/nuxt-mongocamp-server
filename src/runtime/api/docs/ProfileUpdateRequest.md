
# ProfileUpdateRequest

3.1.0, the fields a user changes in its own profile; null removes displayName

## Properties

Name | Type
------------ | -------------
`displayName` | string

## Example

```typescript
import type { ProfileUpdateRequest } from ''

// TODO: Update the object below with actual values
const example = {
  "displayName": null,
} satisfies ProfileUpdateRequest

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as ProfileUpdateRequest
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


