# DocumentApi

All URIs are relative to *http://localhost*

| Method | HTTP request | Description |
|------------- | ------------- | -------------|
| [**_delete**](DocumentApi.md#_delete) | **DELETE** /mongodb/collections/{collectionName}/documents/{documentId} | Delete Document from Collection |
| [**batch**](DocumentApi.md#batchoperation) | **POST** /mongodb/batch | Several Writes in one Request |
| [**countDocuments**](DocumentApi.md#countdocuments) | **GET** /mongodb/collections/{collectionName}/documents/count | Count Documents in Collection |
| [**countDocumentsByBody**](DocumentApi.md#countdocumentsbybody) | **POST** /mongodb/collections/{collectionName}/documents/count | Count Documents in Collection (filter in the body) |
| [**deleteMany**](DocumentApi.md#deletemany) | **DELETE** /mongodb/collections/{collectionName}/documents/many/delete | Delete Many in Collection |
| [**discardDocumentDraft**](DocumentApi.md#discarddocumentdraft) | **POST** /mongodb/collections/{collectionName}/documents/{documentId}/discard-draft | Discard the Draft of a Document |
| [**exportDocuments**](DocumentApi.md#exportdocuments) | **GET** /mongodb/collections/{collectionName}/documents/export | Export Documents of a Collection |
| [**exportDocumentsByBody**](DocumentApi.md#exportdocumentsbybody) | **POST** /mongodb/collections/{collectionName}/documents/export | Export Documents of a Collection (filter in the body) |
| [**find**](DocumentApi.md#find) | **POST** /mongodb/collections/{collectionName}/documents | Documents in Collection |
| [**getDocument**](DocumentApi.md#getdocument) | **GET** /mongodb/collections/{collectionName}/documents/{documentId} | Document from Collection |
| [**getDocumentHistory**](DocumentApi.md#getdocumenthistory) | **GET** /mongodb/collections/{collectionName}/documents/{documentId}/history | History of a Document |
| [**importDocuments**](DocumentApi.md#importdocuments) | **POST** /mongodb/collections/{collectionName}/documents/import | Import Documents into a Collection |
| [**insert**](DocumentApi.md#insert) | **PUT** /mongodb/collections/{collectionName}/documents | Insert Document |
| [**insertMany**](DocumentApi.md#insertmany) | **PUT** /mongodb/collections/{collectionName}/documents/many/insert | Insert many Documents |
| [**listDocuments**](DocumentApi.md#listdocuments) | **GET** /mongodb/collections/{collectionName}/documents | Documents in Collection |
| [**publishDocument**](DocumentApi.md#publishdocument) | **POST** /mongodb/collections/{collectionName}/documents/{documentId}/publish | Publish a Document |
| [**restoreDocument**](DocumentApi.md#restoredocument) | **POST** /mongodb/collections/{collectionName}/documents/{documentId}/restore | Restore a soft-deleted Document |
| [**restoreDocumentVersion**](DocumentApi.md#restoredocumentversion) | **POST** /mongodb/collections/{collectionName}/documents/{documentId}/history/{auditId}/restore | Restore a Version of a Document |
| [**searchDocuments**](DocumentApi.md#searchdocuments) | **POST** /mongodb/collections/{collectionName}/documents/search | Search Documents in Collection |
| [**unpublishDocument**](DocumentApi.md#unpublishdocument) | **POST** /mongodb/collections/{collectionName}/documents/{documentId}/unpublish | Unpublish a Document |
| [**update**](DocumentApi.md#update) | **PATCH** /mongodb/collections/{collectionName}/documents/{documentId} | Update Document in Collection |
| [**updateDocumentPartial**](DocumentApi.md#updatedocumentpartial) | **PATCH** /mongodb/collections/{collectionName}/documents/{documentId}/partial | Update Document Parts in Collection |
| [**updateMany**](DocumentApi.md#updatemanyoperation) | **PATCH** /mongodb/collections/{collectionName}/documents/many/update | Update many in Collection |
| [**watchDocuments**](DocumentApi.md#watchdocuments) | **GET** /mongodb/collections/{collectionName}/documents/watch | Live Updates of a Collection |



## _delete

> DeleteResponse _delete(collectionName, documentId)

Delete Document from Collection

Delete one Document from given Collection. 404 for a document that does not exist (2.0.0).

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { DeleteRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId to delete
    documentId: documentId_example,
  } satisfies DeleteRequest;

  try {
    const data = await api._delete(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId to delete | [Defaults to `undefined`] |

### Return type

[**DeleteResponse**](DeleteResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## batch

> BatchResponse batch(batchRequest)

Several Writes in one Request

Inserts, replaces, partial updates and deletes of documents of any collections in one request (2.10.0). Every operation is checked like its own route (grants, access rules, hooks, validation, behaviours). With &#x60;atomic&#x60; (default) all operations run in one transaction, all or nothing; it needs a replica set or a sharded cluster (501, code 5012 otherwise). With &#x60;atomic: false&#x60; they run one after another and each result is reported (an error stops nothing). At most 1000 operations (413, code 4134).

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { BatchOperationRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // BatchRequest
    batchRequest: ...,
  } satisfies BatchOperationRequest;

  try {
    const data = await api.batch(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **batchRequest** | [BatchRequest](BatchRequest.md) |  | |

### Return type

[**BatchResponse**](BatchResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** | The result of every operation in the order of the request. |  -  |
| **400** | Invalid value for: body |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## countDocuments

> CountResponse countDocuments(collectionName, q, withDeleted, drafts, filter, filterCaseInsensitive)

Count Documents in Collection

Count the Documents of the given Collection that match the filter without loading them

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { CountDocumentsRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. (optional)
    q: q_example,
    // boolean | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. (optional)
    withDeleted: true,
    // boolean | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. (optional)
    drafts: true,
    // string | Filter Query like on the list of documents, by default all documents are counted (optional)
    filter: filter_example,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* (optional)
    filterCaseInsensitive: false,
  } satisfies CountDocumentsRequest;

  try {
    const data = await api.countDocuments(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **q** | `string` | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. | [Optional] [Defaults to `undefined`] |
| **withDeleted** | `boolean` | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. | [Optional] [Defaults to `false`] |
| **drafts** | `boolean` | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. | [Optional] [Defaults to `false`] |
| **filter** | `string` | Filter Query like on the list of documents, by default all documents are counted | [Optional] [Defaults to `undefined`] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* | [Optional] [Defaults to `false`] |

### Return type

[**CountResponse**](CountResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## countDocumentsByBody

> CountResponse countDocumentsByBody(collectionName, countRequest, q, withDeleted, drafts, filterCaseInsensitive)

Count Documents in Collection (filter in the body)

Count the Documents of the given Collection that match the filter without loading them

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { CountDocumentsByBodyRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // CountRequest
    countRequest: {"filter":"country:DE"},
    // string | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. (optional)
    q: q_example,
    // boolean | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. (optional)
    withDeleted: true,
    // boolean | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. (optional)
    drafts: true,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* (optional)
    filterCaseInsensitive: false,
  } satisfies CountDocumentsByBodyRequest;

  try {
    const data = await api.countDocumentsByBody(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **countRequest** | [CountRequest](CountRequest.md) |  | |
| **q** | `string` | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. | [Optional] [Defaults to `undefined`] |
| **withDeleted** | `boolean` | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. | [Optional] [Defaults to `false`] |
| **drafts** | `boolean` | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. | [Optional] [Defaults to `false`] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* | [Optional] [Defaults to `false`] |

### Return type

[**CountResponse**](CountResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## deleteMany

> DeleteResponse deleteMany(collectionName, requestBody, matchAll, filter, filterCaseInsensitive)

Delete Many in Collection

Delete many Documents in given Collection. The body is the filter (a MongoDB filter), or since 3.0.0 &#x60;{ \&quot;$lucene\&quot;: \&quot;&lt;query&gt;\&quot; }&#x60; for a Lucene filter too long for the query parameter filter; one of both.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { DeleteManyRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // { [key: string]: any | null; }
    requestBody: Object,
    // boolean | Allow an empty filter, that matches all documents of the collection (optional)
    matchAll: true,
    // string | Filter Query like on the list of documents, as an alternative to the filter of the request body. Use only one of both. (optional)
    filter: filter_example,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* (optional)
    filterCaseInsensitive: false,
  } satisfies DeleteManyRequest;

  try {
    const data = await api.deleteMany(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **requestBody** | `{ [key: string]: any | null; }` |  | |
| **matchAll** | `boolean` | Allow an empty filter, that matches all documents of the collection | [Optional] [Defaults to `false`] |
| **filter** | `string` | Filter Query like on the list of documents, as an alternative to the filter of the request body. Use only one of both. | [Optional] [Defaults to `undefined`] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* | [Optional] [Defaults to `false`] |

### Return type

[**DeleteResponse**](DeleteResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body, Invalid value for: query parameter matchAll |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## discardDocumentDraft

> UpdateResponse discardDocumentDraft(collectionName, documentId)

Discard the Draft of a Document

Drops the pending changes of a published document of a collection declared with drafts (2.11.0). 400 when there are none. Audited as discardDraft.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { DiscardDocumentDraftRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId of the draft
    documentId: documentId_example,
  } satisfies DiscardDocumentDraftRequest;

  try {
    const data = await api.discardDocumentDraft(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId of the draft | [Defaults to `undefined`] |

### Return type

[**UpdateResponse**](UpdateResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## exportDocuments

> string exportDocuments(collectionName, expand, withDeleted, format, filter, sort, projection, limit, extendedJson, filterCaseInsensitive, trailer)

Export Documents of a Collection

Download the documents of a Collection as a stream: ndjson (one JSON document per line), json (one array) or csv (a header line, nested values as JSON, a text with a comma, a quote or a line break in quotes). The documents are written while the database delivers them, the memory of the server does not depend on the size of the Collection. The columns of a csv export are the fields of &#x60;projection&#x60;, by default the fields of the first 1000 documents. With extendedJson the types of the values are explicit. A failure while the stream is running ends the stream, the status is 200 by then; send trailer&#x3D;true for an end marker. POST takes the filter in the body (no URL limit).

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { ExportDocumentsRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // Array<string> | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. (optional)
    expand: ...,
    // boolean | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. (optional)
    withDeleted: true,
    // string | ndjson (one JSON document per line), json (one array) or csv (optional)
    format: format_example,
    // string | Filter Query like on the list of documents, by default all documents are exported (optional)
    filter: filter_example,
    // Array<string> | Sorting like on the list of documents, a leading - sorts descending (optional)
    sort: ...,
    // Array<string> | The fields to export, for csv they are the columns in this order (optional)
    projection: ...,
    // number | The greatest number of documents, by default all (optional)
    limit: 56,
    // 'relaxed' | 'canonical' | 'plain' | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\"$oid\": ...}, {\"$date\": ...}, {\"$numberDecimal\": ...}; canonical also {\"$numberInt\": ...}, {\"$numberLong\": ...} and {\"$numberDouble\": ...}); a text that looks like a date is {\"$string\": ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). The default of a csv export is plain. (optional)
    extendedJson: extendedJson_example,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* (optional)
    filterCaseInsensitive: false,
    // boolean | true (2.1.0): the export ends with a marker, so a cut-off stream can be told from a complete one. ndjson: a last line {\"$end\":true,\"count\":n}, or {\"$error\":\"...\"} when the stream fails; json: the array is followed by nothing on success and the stream ends without \"]\" on failure (the marker is the closing bracket); csv: a last line \"# end n\" or \"# error ...\". Default false (optional)
    trailer: false,
  } satisfies ExportDocumentsRequest;

  try {
    const data = await api.exportDocuments(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **expand** | `Array<string>` | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. | [Optional] |
| **withDeleted** | `boolean` | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. | [Optional] [Defaults to `false`] |
| **format** | `string` | ndjson (one JSON document per line), json (one array) or csv | [Optional] [Defaults to `&#39;ndjson&#39;`] |
| **filter** | `string` | Filter Query like on the list of documents, by default all documents are exported | [Optional] [Defaults to `undefined`] |
| **sort** | `Array<string>` | Sorting like on the list of documents, a leading - sorts descending | [Optional] |
| **projection** | `Array<string>` | The fields to export, for csv they are the columns in this order | [Optional] |
| **limit** | `number` | The greatest number of documents, by default all | [Optional] [Defaults to `undefined`] |
| **extendedJson** | `relaxed`, `canonical`, `plain` | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\&quot;$oid\&quot;: ...}, {\&quot;$date\&quot;: ...}, {\&quot;$numberDecimal\&quot;: ...}; canonical also {\&quot;$numberInt\&quot;: ...}, {\&quot;$numberLong\&quot;: ...} and {\&quot;$numberDouble\&quot;: ...}); a text that looks like a date is {\&quot;$string\&quot;: ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). The default of a csv export is plain. | [Optional] [Defaults to `&#39;relaxed&#39;`] [Enum: relaxed, canonical, plain] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* | [Optional] [Defaults to `false`] |
| **trailer** | `boolean` | true (2.1.0): the export ends with a marker, so a cut-off stream can be told from a complete one. ndjson: a last line {\&quot;$end\&quot;:true,\&quot;count\&quot;:n}, or {\&quot;$error\&quot;:\&quot;...\&quot;} when the stream fails; json: the array is followed by nothing on success and the stream ends without \&quot;]\&quot; on failure (the marker is the closing bracket); csv: a last line \&quot;# end n\&quot; or \&quot;# error ...\&quot;. Default false | [Optional] [Defaults to `false`] |

### Return type

**string**

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `text/plain`, `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  * Content-Disposition -  <br>  |
| **400** | Invalid value for: query parameter limit |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## exportDocumentsByBody

> string exportDocumentsByBody(collectionName, exportRequest, expand, withDeleted, format, extendedJson, filterCaseInsensitive, trailer)

Export Documents of a Collection (filter in the body)

Download the documents of a Collection as a stream: ndjson (one JSON document per line), json (one array) or csv (a header line, nested values as JSON, a text with a comma, a quote or a line break in quotes). The documents are written while the database delivers them, the memory of the server does not depend on the size of the Collection. The columns of a csv export are the fields of &#x60;projection&#x60;, by default the fields of the first 1000 documents. With extendedJson the types of the values are explicit. A failure while the stream is running ends the stream, the status is 200 by then; send trailer&#x3D;true for an end marker. POST takes the filter in the body (no URL limit).

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { ExportDocumentsByBodyRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // ExportRequest
    exportRequest: {"filter":"country:DE AND age:[18 TO 65]","sort":["-age"],"projection":["name","age"]},
    // Array<string> | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. (optional)
    expand: ...,
    // boolean | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. (optional)
    withDeleted: true,
    // string | ndjson (one JSON document per line), json (one array) or csv (optional)
    format: format_example,
    // 'relaxed' | 'canonical' | 'plain' | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\"$oid\": ...}, {\"$date\": ...}, {\"$numberDecimal\": ...}; canonical also {\"$numberInt\": ...}, {\"$numberLong\": ...} and {\"$numberDouble\": ...}); a text that looks like a date is {\"$string\": ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). The default of a csv export is plain. (optional)
    extendedJson: extendedJson_example,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* (optional)
    filterCaseInsensitive: false,
    // boolean | true (2.1.0): the export ends with a marker, so a cut-off stream can be told from a complete one. ndjson: a last line {\"$end\":true,\"count\":n}, or {\"$error\":\"...\"} when the stream fails; json: the array is followed by nothing on success and the stream ends without \"]\" on failure (the marker is the closing bracket); csv: a last line \"# end n\" or \"# error ...\". Default false (optional)
    trailer: false,
  } satisfies ExportDocumentsByBodyRequest;

  try {
    const data = await api.exportDocumentsByBody(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **exportRequest** | [ExportRequest](ExportRequest.md) |  | |
| **expand** | `Array<string>` | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. | [Optional] |
| **withDeleted** | `boolean` | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. | [Optional] [Defaults to `false`] |
| **format** | `string` | ndjson (one JSON document per line), json (one array) or csv | [Optional] [Defaults to `&#39;ndjson&#39;`] |
| **extendedJson** | `relaxed`, `canonical`, `plain` | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\&quot;$oid\&quot;: ...}, {\&quot;$date\&quot;: ...}, {\&quot;$numberDecimal\&quot;: ...}; canonical also {\&quot;$numberInt\&quot;: ...}, {\&quot;$numberLong\&quot;: ...} and {\&quot;$numberDouble\&quot;: ...}); a text that looks like a date is {\&quot;$string\&quot;: ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). The default of a csv export is plain. | [Optional] [Defaults to `&#39;relaxed&#39;`] [Enum: relaxed, canonical, plain] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* | [Optional] [Defaults to `false`] |
| **trailer** | `boolean` | true (2.1.0): the export ends with a marker, so a cut-off stream can be told from a complete one. ndjson: a last line {\&quot;$end\&quot;:true,\&quot;count\&quot;:n}, or {\&quot;$error\&quot;:\&quot;...\&quot;} when the stream fails; json: the array is followed by nothing on success and the stream ends without \&quot;]\&quot; on failure (the marker is the closing bracket); csv: a last line \&quot;# end n\&quot; or \&quot;# error ...\&quot;. Default false | [Optional] [Defaults to `false`] |

### Return type

**string**

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `text/plain`, `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  * Content-Disposition -  <br>  |
| **400** | Invalid value for: query parameter limit |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## find

> Array&lt;{ [key: string]: any | null; }&gt; find(collectionName, mongoFindRequest, q, expand, withDeleted, drafts, rowsPerPage, page, count, after, extendedJson)

Documents in Collection

Alternative to GET Route for more complex queries and URL max. Length

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { FindRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // MongoFindRequest
    mongoFindRequest: {"filter":{"additionalProp1":"string","additionalProp2":123},"sort":{"additionalProp2":-1},"projection":{"additionalProp1":1,"additionalProp2":1}},
    // string | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. (optional)
    q: q_example,
    // Array<string> | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. (optional)
    expand: ...,
    // boolean | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. (optional)
    withDeleted: true,
    // boolean | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. (optional)
    drafts: true,
    // number | Count elements per page (optional)
    rowsPerPage: 100,
    // number | Requested page of the ResultSets (optional)
    page: 1,
    // 'exact' | 'none' | How the result is counted: exact (default) or none (no count headers, no count query) (optional)
    count: exact,
    // string | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page (optional)
    after: ,
    // 'relaxed' | 'canonical' | 'plain' | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\"$oid\": ...}, {\"$date\": ...}, {\"$numberDecimal\": ...}; canonical also {\"$numberInt\": ...}, {\"$numberLong\": ...} and {\"$numberDouble\": ...}); a text that looks like a date is {\"$string\": ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). (optional)
    extendedJson: extendedJson_example,
  } satisfies FindRequest;

  try {
    const data = await api.find(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **mongoFindRequest** | [MongoFindRequest](MongoFindRequest.md) |  | |
| **q** | `string` | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. | [Optional] [Defaults to `undefined`] |
| **expand** | `Array<string>` | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. | [Optional] |
| **withDeleted** | `boolean` | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. | [Optional] [Defaults to `false`] |
| **drafts** | `boolean` | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. | [Optional] [Defaults to `false`] |
| **rowsPerPage** | `number` | Count elements per page | [Optional] [Defaults to `undefined`] |
| **page** | `number` | Requested page of the ResultSets | [Optional] [Defaults to `undefined`] |
| **count** | `exact`, `none` | How the result is counted: exact (default) or none (no count headers, no count query) | [Optional] [Defaults to `&#39;exact&#39;`] [Enum: exact, none] |
| **after** | `string` | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page | [Optional] [Defaults to `undefined`] |
| **extendedJson** | `relaxed`, `canonical`, `plain` | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\&quot;$oid\&quot;: ...}, {\&quot;$date\&quot;: ...}, {\&quot;$numberDecimal\&quot;: ...}; canonical also {\&quot;$numberInt\&quot;: ...}, {\&quot;$numberLong\&quot;: ...} and {\&quot;$numberDouble\&quot;: ...}); a text that looks like a date is {\&quot;$string\&quot;: ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). | [Optional] [Defaults to `&#39;relaxed&#39;`] [Enum: relaxed, canonical, plain] |

### Return type

**Array<{ [key: string]: any | null; }>**

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  * x-pagination-count-rows - count all elements <br>  * x-pagination-rows-per-page - Count elements per page <br>  * x-pagination-current-page - Current page <br>  * x-pagination-count-pages - Count pages <br>  * x-pagination-next - Cursor of the next page (only with the parameter after, missing on the last page) <br>  |
| **400** | Invalid value for: body, Invalid value for: query parameter rowsPerPage, Invalid value for: query parameter page |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## getDocument

> { [key: string]: any | null; } getDocument(collectionName, documentId, expand, withDeleted, drafts, extendedJson)

Document from Collection

Get one Document from given Collection

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { GetDocumentRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId to read
    documentId: documentId_example,
    // Array<string> | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. (optional)
    expand: ...,
    // boolean | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. (optional)
    withDeleted: true,
    // boolean | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. (optional)
    drafts: true,
    // 'relaxed' | 'canonical' | 'plain' | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\"$oid\": ...}, {\"$date\": ...}, {\"$numberDecimal\": ...}; canonical also {\"$numberInt\": ...}, {\"$numberLong\": ...} and {\"$numberDouble\": ...}); a text that looks like a date is {\"$string\": ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). (optional)
    extendedJson: extendedJson_example,
  } satisfies GetDocumentRequest;

  try {
    const data = await api.getDocument(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId to read | [Defaults to `undefined`] |
| **expand** | `Array<string>` | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. | [Optional] |
| **withDeleted** | `boolean` | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. | [Optional] [Defaults to `false`] |
| **drafts** | `boolean` | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. | [Optional] [Defaults to `false`] |
| **extendedJson** | `relaxed`, `canonical`, `plain` | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\&quot;$oid\&quot;: ...}, {\&quot;$date\&quot;: ...}, {\&quot;$numberDecimal\&quot;: ...}; canonical also {\&quot;$numberInt\&quot;: ...}, {\&quot;$numberLong\&quot;: ...} and {\&quot;$numberDouble\&quot;: ...}); a text that looks like a date is {\&quot;$string\&quot;: ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). | [Optional] [Defaults to `&#39;relaxed&#39;`] [Enum: relaxed, canonical, plain] |

### Return type

**{ [key: string]: any | null; }**

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## getDocumentHistory

> Array&lt;AuditEntry&gt; getDocumentHistory(collectionName, documentId, rowsPerPage, page, extendedJson)

History of a Document

The audit records of a document of a collection declared with audit, newest first (2.3.0). For users who can read the document; administrators of the collection also get the history of deleted documents. 404 for a collection without audit.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { GetDocumentHistoryRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId of the history
    documentId: documentId_example,
    // number (optional)
    rowsPerPage: 789,
    // number (optional)
    page: 789,
    // 'relaxed' | 'canonical' | 'plain' | relaxed (default), canonical or plain, as for the documents. (optional)
    extendedJson: extendedJson_example,
  } satisfies GetDocumentHistoryRequest;

  try {
    const data = await api.getDocumentHistory(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId of the history | [Defaults to `undefined`] |
| **rowsPerPage** | `number` |  | [Optional] [Defaults to `undefined`] |
| **page** | `number` |  | [Optional] [Defaults to `undefined`] |
| **extendedJson** | `relaxed`, `canonical`, `plain` | relaxed (default), canonical or plain, as for the documents. | [Optional] [Defaults to `undefined`] [Enum: relaxed, canonical, plain] |

### Return type

[**Array&lt;AuditEntry&gt;**](AuditEntry.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## importDocuments

> ImportResponse importDocuments(collectionName, body)

Import Documents into a Collection

Store the documents of the request body: one JSON document per line (NDJSON, as written by the export). A line is read like a document in the body of an insert (Extended JSON wrappers, dates). The body is read as a stream and the documents are stored in batches without ordering, a line that cannot be stored does not stop the others: the answer counts what was read, stored and failed and names the first failed lines (&#x60;errors&#x60;, &#x60;index&#x60; is the number of the line). The size of the body is limited by IMPORT_MAX_BYTES (413 above), there is no time limit. Since 2.0.0 an import that is aborted (413, a line that is too long, a database or connection error) stores nothing: the documents stored before the abort are deleted again, x-error-additional-info says so.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { ImportDocumentsRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string
    body: body_example,
  } satisfies ImportDocumentsRequest;

  try {
    const data = await api.importDocuments(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **body** | `string` |  | |

### Return type

[**ImportResponse**](ImportResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `text/plain`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## insert

> InsertResponse insert(collectionName, requestBody)

Insert Document

Insert one Document in given Collection

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { InsertRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // { [key: string]: any | null; } | JSON Representation for your Document.
    requestBody: {"key1":"value","key2":true,"key3":{"creationDate":"2026-11-15T20:14:28.832Z"}},
  } satisfies InsertRequest;

  try {
    const data = await api.insert(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **requestBody** | `{ [key: string]: any | null; }` | JSON Representation for your Document. | |

### Return type

[**InsertResponse**](InsertResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## insertMany

> InsertResponse insertMany(collectionName, ordered, requestBody)

Insert many Documents

Insert many documents in given Collection

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { InsertManyRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // boolean | true (default): the insert stops at the first document that fails (answer 409 for a duplicate key). false: all documents that can be stored are stored, the others are listed in `errors` of the answer. (optional)
    ordered: true,
    // Array<{ [key: string]: any | null; }> (optional)
    requestBody: ...,
  } satisfies InsertManyRequest;

  try {
    const data = await api.insertMany(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **ordered** | `boolean` | true (default): the insert stops at the first document that fails (answer 409 for a duplicate key). false: all documents that can be stored are stored, the others are listed in &#x60;errors&#x60; of the answer. | [Optional] [Defaults to `true`] |
| **requestBody** | `Array<{ [key: string]: any | null; }>` |  | [Optional] |

### Return type

[**InsertResponse**](InsertResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body, Invalid value for: query parameter ordered |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## listDocuments

> Array&lt;{ [key: string]: any | null; }&gt; listDocuments(collectionName, q, expand, withDeleted, drafts, filter, sort, projection, rowsPerPage, page, count, after, extendedJson, filterCaseInsensitive)

Documents in Collection

Get Documents paginated from given Collection

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { ListDocumentsRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. (optional)
    q: q_example,
    // Array<string> | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. (optional)
    expand: ...,
    // boolean | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. (optional)
    withDeleted: true,
    // boolean | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. (optional)
    drafts: true,
    // string | MongoDB filter query, all documents by default (optional)
    filter: filter_example,
    // Array<string> | MongoDB sorting (optional)
    sort: [],
    // Array<string> | MongoDB projection (optional)
    projection: [],
    // number | Count elements per page (optional)
    rowsPerPage: 100,
    // number | Requested page of the ResultSets (optional)
    page: 1,
    // 'exact' | 'none' | How the result is counted: exact (default) or none (no count headers, no count query) (optional)
    count: exact,
    // string | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page (optional)
    after: ,
    // 'relaxed' | 'canonical' | 'plain' | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\"$oid\": ...}, {\"$date\": ...}, {\"$numberDecimal\": ...}; canonical also {\"$numberInt\": ...}, {\"$numberLong\": ...} and {\"$numberDouble\": ...}); a text that looks like a date is {\"$string\": ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). (optional)
    extendedJson: extendedJson_example,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* (optional)
    filterCaseInsensitive: false,
  } satisfies ListDocumentsRequest;

  try {
    const data = await api.listDocuments(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **q** | `string` | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. | [Optional] [Defaults to `undefined`] |
| **expand** | `Array<string>` | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. | [Optional] |
| **withDeleted** | `boolean` | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. | [Optional] [Defaults to `false`] |
| **drafts** | `boolean` | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. | [Optional] [Defaults to `false`] |
| **filter** | `string` | MongoDB filter query, all documents by default | [Optional] [Defaults to `undefined`] |
| **sort** | `Array<string>` | MongoDB sorting | [Optional] |
| **projection** | `Array<string>` | MongoDB projection | [Optional] |
| **rowsPerPage** | `number` | Count elements per page | [Optional] [Defaults to `undefined`] |
| **page** | `number` | Requested page of the ResultSets | [Optional] [Defaults to `undefined`] |
| **count** | `exact`, `none` | How the result is counted: exact (default) or none (no count headers, no count query) | [Optional] [Defaults to `&#39;exact&#39;`] [Enum: exact, none] |
| **after** | `string` | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page | [Optional] [Defaults to `undefined`] |
| **extendedJson** | `relaxed`, `canonical`, `plain` | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\&quot;$oid\&quot;: ...}, {\&quot;$date\&quot;: ...}, {\&quot;$numberDecimal\&quot;: ...}; canonical also {\&quot;$numberInt\&quot;: ...}, {\&quot;$numberLong\&quot;: ...} and {\&quot;$numberDouble\&quot;: ...}); a text that looks like a date is {\&quot;$string\&quot;: ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). | [Optional] [Defaults to `&#39;relaxed&#39;`] [Enum: relaxed, canonical, plain] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* | [Optional] [Defaults to `false`] |

### Return type

**Array<{ [key: string]: any | null; }>**

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  * x-pagination-count-rows - count all elements <br>  * x-pagination-rows-per-page - Count elements per page <br>  * x-pagination-current-page - Current page <br>  * x-pagination-count-pages - Count pages <br>  * x-pagination-next - Cursor of the next page (only with the parameter after, missing on the last page) <br>  |
| **400** | Invalid value for: query parameter rowsPerPage, Invalid value for: query parameter page |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## publishDocument

> UpdateResponse publishDocument(collectionName, documentId)

Publish a Document

Makes the working copy of a document of a collection declared with drafts its published state (2.11.0), validated like a write; sets _status published, publishedAt and publishedBy. Audited as publish. 400 for a collection without drafts.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { PublishDocumentRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId to publish
    documentId: documentId_example,
  } satisfies PublishDocumentRequest;

  try {
    const data = await api.publishDocument(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId to publish | [Defaults to `undefined`] |

### Return type

[**UpdateResponse**](UpdateResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## restoreDocument

> UpdateResponse restoreDocument(collectionName, documentId)

Restore a soft-deleted Document

Removes the deleted mark of a document of a collection declared with softDelete (2.3.0). 404 for a collection without soft delete and for a document that is missing or not deleted.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { RestoreDocumentRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId to restore
    documentId: documentId_example,
  } satisfies RestoreDocumentRequest;

  try {
    const data = await api.restoreDocument(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId to restore | [Defaults to `undefined`] |

### Return type

[**UpdateResponse**](UpdateResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## restoreDocumentVersion

> UpdateResponse restoreDocumentVersion(collectionName, documentId, auditId, state)

Restore a Version of a Document

Puts a document back to its state after (state&#x3D;before: before) an audit record of a collection declared with audit (2.11.0): a replace through validation, behaviours and access rules (a versioned document gets a new version), or an insert when the document was deleted. Audited as restore. 400 for a collection without audit or a record without that state, 404 for a record of another document or a document outside the scope of the caller. Needs write and read.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { RestoreDocumentVersionRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId to restore
    documentId: documentId_example,
    // string | The _id of the audit record (hex)
    auditId: auditId_example,
    // 'after' | 'before' | after (default) or before the audited write (optional)
    state: state_example,
  } satisfies RestoreDocumentVersionRequest;

  try {
    const data = await api.restoreDocumentVersion(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId to restore | [Defaults to `undefined`] |
| **auditId** | `string` | The _id of the audit record (hex) | [Defaults to `undefined`] |
| **state** | `after`, `before` | after (default) or before the audited write | [Optional] [Defaults to `undefined`] [Enum: after, before] |

### Return type

[**UpdateResponse**](UpdateResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## searchDocuments

> Array&lt;{ [key: string]: any | null; }&gt; searchDocuments(collectionName, searchRequest, q, expand, withDeleted, drafts, rowsPerPage, page, count, after, extendedJson, filterCaseInsensitive)

Search Documents in Collection

The list of documents with the parameters in the request body: for filters that are too long for the URL (a URL of more than 2048 characters is refused by the server before the request is handled, without CORS headers). The filter is a Lucene query like in the list, the answer and the pagination headers are the same.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { SearchDocumentsRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // SearchRequest
    searchRequest: {"filter":"name:John AND age:[18 TO 65]","sort":["-age"],"projection":["name","age"]},
    // string | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. (optional)
    q: q_example,
    // Array<string> | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. (optional)
    expand: ...,
    // boolean | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. (optional)
    withDeleted: true,
    // boolean | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. (optional)
    drafts: true,
    // number | Count elements per page (optional)
    rowsPerPage: 100,
    // number | Requested page of the ResultSets (optional)
    page: 1,
    // 'exact' | 'none' | How the result is counted: exact (default) or none (no count headers, no count query) (optional)
    count: exact,
    // string | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page (optional)
    after: ,
    // 'relaxed' | 'canonical' | 'plain' | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\"$oid\": ...}, {\"$date\": ...}, {\"$numberDecimal\": ...}; canonical also {\"$numberInt\": ...}, {\"$numberLong\": ...} and {\"$numberDouble\": ...}); a text that looks like a date is {\"$string\": ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). (optional)
    extendedJson: extendedJson_example,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* (optional)
    filterCaseInsensitive: false,
  } satisfies SearchDocumentsRequest;

  try {
    const data = await api.searchDocuments(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **searchRequest** | [SearchRequest](SearchRequest.md) |  | |
| **q** | `string` | Full-text search (2.10.0, collections declared with search): the words; the best matches first unless sort is given. 400 for a collection without search. | [Optional] [Defaults to `undefined`] |
| **expand** | `Array<string>` | References to expand (2.4.0): declared ref fields of the collection, repeated or comma separated, at most 5. Each becomes the referenced document, read with the grant and the read scope of its collection (null, or left out of an array, when the caller cannot read it). 400 for a field that is no reference. | [Optional] |
| **withDeleted** | `boolean` | Soft-deleted documents too (collections declared with softDelete, 2.3.0); needs the administrate grant of the collection, 403 otherwise. | [Optional] [Defaults to `false`] |
| **drafts** | `boolean` | The working copies (2.11.0, collections declared with drafts), also of documents that were never published; needs the write grant (and drafts.readers or the update rule), 403 otherwise. | [Optional] [Defaults to `false`] |
| **rowsPerPage** | `number` | Count elements per page | [Optional] [Defaults to `undefined`] |
| **page** | `number` | Requested page of the ResultSets | [Optional] [Defaults to `undefined`] |
| **count** | `exact`, `none` | How the result is counted: exact (default) or none (no count headers, no count query) | [Optional] [Defaults to `&#39;exact&#39;`] [Enum: exact, none] |
| **after** | `string` | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page | [Optional] [Defaults to `undefined`] |
| **extendedJson** | `relaxed`, `canonical`, `plain` | relaxed (default since 2.0.0) or canonical: the documents as MongoDB Extended JSON with the types of their values ({\&quot;$oid\&quot;: ...}, {\&quot;$date\&quot;: ...}, {\&quot;$numberDecimal\&quot;: ...}; canonical also {\&quot;$numberInt\&quot;: ...}, {\&quot;$numberLong\&quot;: ...} and {\&quot;$numberDouble\&quot;: ...}); a text that looks like a date is {\&quot;$string\&quot;: ...}. plain: the format of 1.x (ids and dates as strings, every number as JSON number, no types). | [Optional] [Defaults to `&#39;relaxed&#39;`] [Enum: relaxed, canonical, plain] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* | [Optional] [Defaults to `false`] |

### Return type

**Array<{ [key: string]: any | null; }>**

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  * x-pagination-count-rows - count all elements <br>  * x-pagination-rows-per-page - Count elements per page <br>  * x-pagination-current-page - Current page <br>  * x-pagination-count-pages - Count pages <br>  * x-pagination-next - Cursor of the next page (only with the parameter after, missing on the last page) <br>  |
| **400** | Invalid value for: body, Invalid value for: query parameter rowsPerPage, Invalid value for: query parameter page |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## unpublishDocument

> UpdateResponse unpublishDocument(collectionName, documentId)

Unpublish a Document

Makes a document of a collection declared with drafts a draft again (2.11.0): its working copy becomes the document, readers no longer see it. Audited as unpublish.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { UnpublishDocumentRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId to unpublish
    documentId: documentId_example,
  } satisfies UnpublishDocumentRequest;

  try {
    const data = await api.unpublishDocument(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId to unpublish | [Defaults to `undefined`] |

### Return type

[**UpdateResponse**](UpdateResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## update

> UpdateResponse update(collectionName, documentId, requestBody, extendedJson)

Update Document in Collection

\&#39;Replace\&#39; one Document with the new document from Request in Collection. 404 for a document that does not exist (2.0.0).

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { UpdateRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId to update
    documentId: documentId_example,
    // { [key: string]: any | null; }
    requestBody: Object,
    // 'relaxed' | 'canonical' | 'plain' | 2.8.0 in the spec (read since 2.6.0): the mode of the document current of a version conflict (409, code 4092): relaxed (default) or canonical Extended JSON, or plain. (optional)
    extendedJson: extendedJson_example,
  } satisfies UpdateRequest;

  try {
    const data = await api.update(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId to update | [Defaults to `undefined`] |
| **requestBody** | `{ [key: string]: any | null; }` |  | |
| **extendedJson** | `relaxed`, `canonical`, `plain` | 2.8.0 in the spec (read since 2.6.0): the mode of the document current of a version conflict (409, code 4092): relaxed (default) or canonical Extended JSON, or plain. | [Optional] [Defaults to `undefined`] [Enum: relaxed, canonical, plain] |

### Return type

[**UpdateResponse**](UpdateResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## updateDocumentPartial

> UpdateResponse updateDocumentPartial(collectionName, documentId, requestBody, extendedJson)

Update Document Parts in Collection

Update the document Parts with the values from the Request. 404 for a document that does not exist (2.0.0).

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { UpdateDocumentPartialRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // string | DocumentId to update
    documentId: documentId_example,
    // { [key: string]: any | null; }
    requestBody: Object,
    // 'relaxed' | 'canonical' | 'plain' | 2.8.0 in the spec (read since 2.6.0): the mode of the document current of a version conflict (409, code 4092): relaxed (default) or canonical Extended JSON, or plain. (optional)
    extendedJson: extendedJson_example,
  } satisfies UpdateDocumentPartialRequest;

  try {
    const data = await api.updateDocumentPartial(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **documentId** | `string` | DocumentId to update | [Defaults to `undefined`] |
| **requestBody** | `{ [key: string]: any | null; }` |  | |
| **extendedJson** | `relaxed`, `canonical`, `plain` | 2.8.0 in the spec (read since 2.6.0): the mode of the document current of a version conflict (409, code 4092): relaxed (default) or canonical Extended JSON, or plain. | [Optional] [Defaults to `undefined`] [Enum: relaxed, canonical, plain] |

### Return type

[**UpdateResponse**](UpdateResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## updateMany

> UpdateResponse updateMany(collectionName, updateRequest, matchAll, filter, filterCaseInsensitive)

Update many in Collection

Update many Documents in given Collection. &#x60;filter&#x60; of the body is a MongoDB filter, or since 3.0.0 &#x60;{ \&quot;$lucene\&quot;: \&quot;&lt;query&gt;\&quot; }&#x60; for a Lucene filter too long for the query parameter filter; one of both.

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { UpdateManyOperationRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const config = new Configuration({ 
    // To configure HTTP basic authorization: httpAuth1
    username: "YOUR USERNAME",
    password: "YOUR PASSWORD",
    // Configure HTTP bearer authorization: httpAuth
    accessToken: "YOUR BEARER TOKEN",
    // To configure API key authorization: apiKeyAuth
    apiKey: "YOUR API KEY",
  });
  const api = new DocumentApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // UpdateManyRequest
    updateRequest: ...,
    // boolean | Allow an empty filter, that matches all documents of the collection (optional)
    matchAll: true,
    // string | Filter Query like on the list of documents, as an alternative to the filter of the request body. Use only one of both. (optional)
    filter: filter_example,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* (optional)
    filterCaseInsensitive: false,
  } satisfies UpdateManyOperationRequest;

  try {
    const data = await api.updateMany(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **updateRequest** | [UpdateManyRequest](UpdateManyRequest.md) |  | |
| **matchAll** | `boolean` | Allow an empty filter, that matches all documents of the collection | [Optional] [Defaults to `false`] |
| **filter** | `string` | Filter Query like on the list of documents, as an alternative to the filter of the request body. Use only one of both. | [Optional] [Defaults to `undefined`] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case (the behaviour before 2.0.0). By default they are case-sensitive, so an index on the field serves a prefix like name:abc* | [Optional] [Defaults to `false`] |

### Return type

[**UpdateResponse**](UpdateResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body, Invalid value for: query parameter matchAll |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## watchDocuments

> string watchDocuments(collectionName, expand, followRefs, filter, filterCaseInsensitive, lastEventID)

Live Updates of a Collection

The changes of the documents as Server-Sent Events (2.3.0), scoped like every read and by &#x60;filter&#x60;. Events: &#x60;upsert&#x60; (data &#x60;{ id, document }&#x60;, a document that is in the scope), &#x60;remove&#x60; (data &#x60;{ id }&#x60;, deleted or left the scope), &#x60;reset&#x60; (the client loads again). With &#x60;followRefs&#x3D;true&#x60; and &#x60;expand&#x60; (2.10.0) a change of a referenced document sends &#x60;upsert&#x60; (without id) for the documents that refer to it, &#x60;refresh&#x60; when more than 100 do (the client loads again). The &#x60;id&#x60; of an event is the resume token: send it as &#x60;Last-Event-ID&#x60; to resume. A comment every 25 seconds. Needs a replica set or a sharded cluster: 501 (code 5011) otherwise; at most &#x60;WATCH_MAX_STREAMS&#x60; streams per instance (503).

### Example

```ts
import {
  Configuration,
  DocumentApi,
} from '';
import type { WatchDocumentsRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const api = new DocumentApi();

  const body = {
    // string | The name of your MongoDb Collection
    collectionName: collectionName_example,
    // Array<string> | References to expand in each upsert (2.4.0), like on the list of documents. A change of a referenced document sends no event, unless followRefs (2.10.0). (optional)
    expand: ...,
    // boolean | With expand (2.10.0): a change of a referenced document sends upsert for the documents that refer to it (refresh beyond 100). (optional)
    followRefs: true,
    // string | Lucene filter of the documents to watch. (optional)
    filter: filter_example,
    // boolean (optional)
    filterCaseInsensitive: true,
    // string | The id of the last event the client got, to resume after it. (optional)
    lastEventID: lastEventID_example,
  } satisfies WatchDocumentsRequest;

  try {
    const data = await api.watchDocuments(body);
    console.log(data);
  } catch (error) {
    console.error(error);
  }
}

// Run the test
example().catch(console.error);
```

### Parameters


| Name | Type | Description  | Notes |
|------------- | ------------- | ------------- | -------------|
| **collectionName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **expand** | `Array<string>` | References to expand in each upsert (2.4.0), like on the list of documents. A change of a referenced document sends no event, unless followRefs (2.10.0). | [Optional] |
| **followRefs** | `boolean` | With expand (2.10.0): a change of a referenced document sends upsert for the documents that refer to it (refresh beyond 100). | [Optional] [Defaults to `undefined`] |
| **filter** | `string` | Lucene filter of the documents to watch. | [Optional] [Defaults to `undefined`] |
| **filterCaseInsensitive** | `boolean` |  | [Optional] [Defaults to `undefined`] |
| **lastEventID** | `string` | The id of the last event the client got, to resume after it. | [Optional] [Defaults to `undefined`] |

### Return type

**string**

### Authorization

No authorization required

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `text/event-stream`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** | text/event-stream |  -  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)

