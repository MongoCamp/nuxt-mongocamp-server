
# CollectionDeclarationAccess

The access rules of the declaration (2.10.0), per operation: all, none, roles or custom (a function on the server). A missing rule is all.

## Properties

Name | Type
------------ | -------------
`read` | [AccessRuleSummary](AccessRuleSummary.md)
`create` | [AccessRuleSummary](AccessRuleSummary.md)
`update` | [AccessRuleSummary](AccessRuleSummary.md)
`_delete` | [AccessRuleSummary](AccessRuleSummary.md)
`adminBypass` | boolean

## Example

```typescript
import type { CollectionDeclarationAccess } from ''

// TODO: Update the object below with actual values
const example = {
  "read": null,
  "create": null,
  "update": null,
  "_delete": null,
  "adminBypass": null,
} satisfies CollectionDeclarationAccess

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as CollectionDeclarationAccess
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


