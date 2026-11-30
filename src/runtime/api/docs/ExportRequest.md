
# ExportRequest


## Properties

Name | Type
------------ | -------------
`filter` | string
`sort` | Array&lt;string&gt;
`projection` | Array&lt;string&gt;
`limit` | number
`expand` | Array&lt;string&gt;

## Example

```typescript
import type { ExportRequest } from ''

// TODO: Update the object below with actual values
const example = {
  "filter": null,
  "sort": null,
  "projection": null,
  "limit": null,
  "expand": null,
} satisfies ExportRequest

console.log(example)

// Convert the instance to a JSON string
const exampleJSON: string = JSON.stringify(example)
console.log(exampleJSON)

// Parse the JSON string back to an object
const exampleParsed = JSON.parse(exampleJSON) as ExportRequest
console.log(exampleParsed)
```

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


