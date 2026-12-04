
# CollectionDeclaration


## Properties

Name | Type
------------ | -------------
`name` | string
`database` | string
`validation` | string
`systemFields` | Array&lt;string&gt;
`protectedFields` | Array&lt;string&gt;
`indexes` | [Array&lt;CollectionDeclarationIndexesInner&gt;](CollectionDeclarationIndexesInner.md)
`refs` | [Array&lt;CollectionDeclarationRefsInner&gt;](CollectionDeclarationRefsInner.md)
`referencedBy` | [Array&lt;CollectionDeclarationReferencedByInner&gt;](CollectionDeclarationReferencedByInner.md)
`timestamps` | [CollectionDeclarationTimestamps](CollectionDeclarationTimestamps.md)
`owner` | [CollectionDeclarationOwner](CollectionDeclarationOwner.md)
`softDelete` | [CollectionDeclarationSoftDelete](CollectionDeclarationSoftDelete.md)
`versioned` | [CollectionDeclarationVersioned](CollectionDeclarationVersioned.md)
`audit` | [CollectionDeclarationAudit](CollectionDeclarationAudit.md)
`views` | [Array&lt;CollectionDeclarationViewsInner&gt;](CollectionDeclarationViewsInner.md)
`search` | [CollectionDeclarationSearch](CollectionDeclarationSearch.md)
`embedding` | [CollectionDeclarationEmbedding](CollectionDeclarationEmbedding.md)
`tenant` | [CollectionDeclarationTenant](CollectionDeclarationTenant.md)
`drafts` | [CollectionDeclarationDrafts](CollectionDeclarationDrafts.md)
`access` | [CollectionDeclarationAccess](CollectionDeclarationAccess.md)

## Example

```typescript
import type { CollectionDeclaration } from ''

// TODO: Update the object below with actual values
const example = {
  "name": null,
  "database": null,
  "validation": null,
  "systemFields": null,
  "protectedFields": null,
  "indexes": null,
  "refs": null,
  "referencedBy": null,
  "timestamps": null,
  "owner": null,
  "softDelete": null,
  "versioned": null,
  "audit": null,
  "views": null,
  "search": null,
  "embedding": null,
  "tenant": null,
  "drafts": null,
  "access": null,
} satisfies CollectionDeclaration

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as CollectionDeclaration
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


