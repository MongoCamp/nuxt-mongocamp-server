
# AccessRuleSummary

An access rule of a declared collection as clients see it (2.10.0).

## Properties

Name | Type
------------ | -------------
`kind` | string
`roles` | Array&lt;string&gt;

## Example

```typescript
import type { AccessRuleSummary } from ''

// TODO: Update the object below with actual values
const example = {
  "kind": null,
  "roles": null,
} satisfies AccessRuleSummary

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as AccessRuleSummary
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


