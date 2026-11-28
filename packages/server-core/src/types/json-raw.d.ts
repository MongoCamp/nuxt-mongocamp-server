// JSON.rawJSON (TC39 "JSON.parse source text access", Node >= 21) is not in the TypeScript lib yet
interface JSON {
  rawJSON: (text: string) => unknown
}
