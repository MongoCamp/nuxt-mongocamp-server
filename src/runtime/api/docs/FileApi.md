# FileApi

All URIs are relative to *http://localhost*

| Method | HTTP request | Description |
|------------- | ------------- | -------------|
| [**createFileLink**](FileApi.md#createfilelink) | **POST** /mongodb/buckets/{bucketName}/files/{fileId}/link | Signed Link of a File |
| [**deleteFile**](FileApi.md#deletefile) | **DELETE** /mongodb/buckets/{bucketName}/files/{fileId} | Delete File from Bucket |
| [**findFiles**](FileApi.md#findfiles) | **POST** /mongodb/buckets/{bucketName}/files | Files in Bucket |
| [**getFile**](FileApi.md#getfile) | **GET** /mongodb/buckets/{bucketName}/files/{fileId}/file | File from Bucket |
| [**getFileInformation**](FileApi.md#getfileinformation) | **GET** /mongodb/buckets/{bucketName}/files/{fileId} | FileInformation from Bucket |
| [**getSignedFile**](FileApi.md#getsignedfile) | **GET** /files/signed/{token} | Download by Signed Link |
| [**insertFile**](FileApi.md#insertfile) | **PUT** /mongodb/buckets/{bucketName}/files | Insert File |
| [**listFiles**](FileApi.md#listfiles) | **GET** /mongodb/buckets/{bucketName}/files | Files in Bucket |
| [**searchFiles**](FileApi.md#searchfiles) | **POST** /mongodb/buckets/{bucketName}/files/search | Search Files in Bucket |
| [**updateFileInformation**](FileApi.md#updatefileinformationoperation) | **PATCH** /mongodb/buckets/{bucketName}/files/{fileId} | Update FileInformation in Bucket |



## createFileLink

> FileLink createFileLink(bucketName, fileId, fileLinkRequest)

Signed Link of a File

A signed, expiring link that downloads the file (or an image variant of a declared bucket) without authentication (2.11.0): GET /files/signed/{token}. expiresIn in seconds or as duration (default 1h, at most FILE_LINK_MAX_DURATION). Needs the read grant of the bucket and its read rules.

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { CreateFileLinkRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of the bucket
    bucketName: bucketName_example,
    // string | The id of the file
    fileId: fileId_example,
    // FileLinkRequest (optional)
    fileLinkRequest: ...,
  } satisfies CreateFileLinkRequest;

  try {
    const data = await api.createFileLink(body);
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
| **bucketName** | `string` | The name of the bucket | [Defaults to `undefined`] |
| **fileId** | `string` | The id of the file | [Defaults to `undefined`] |
| **fileLinkRequest** | [FileLinkRequest](FileLinkRequest.md) |  | [Optional] |

### Return type

[**FileLink**](FileLink.md)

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


## deleteFile

> DeleteResponse deleteFile(bucketName, fileId)

Delete File from Bucket

Delete one File from given Bucket. 404 for a file that does not exist (2.0.0).

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { DeleteFileRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    bucketName: bucketName_example,
    // string | fileId to delete
    fileId: fileId_example,
  } satisfies DeleteFileRequest;

  try {
    const data = await api.deleteFile(body);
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
| **bucketName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **fileId** | `string` | fileId to delete | [Defaults to `undefined`] |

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


## findFiles

> Array&lt;FileInformation&gt; findFiles(bucketName, mongoFindRequest, rowsPerPage, page, count, after)

Files in Bucket

Alternative to GET Route for more complex queries and URL max. Length

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { FindFilesRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    bucketName: bucketName_example,
    // MongoFindRequest
    mongoFindRequest: {"filter":{"filename":"myfile.json","uploadDate":{"$gte":"2022-03-15T00:00:00.000Z"}},"sort":{"uploadDate":-1},"projection":{}},
    // number | Count elements per page (optional)
    rowsPerPage: 100,
    // number | Requested page of the ResultSets (optional)
    page: 1,
    // 'exact' | 'none' | How the result is counted: exact (default) or none (no count headers, no count query) (optional)
    count: exact,
    // string | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page (optional)
    after: ,
  } satisfies FindFilesRequest;

  try {
    const data = await api.findFiles(body);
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
| **bucketName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **mongoFindRequest** | [MongoFindRequest](MongoFindRequest.md) |  | |
| **rowsPerPage** | `number` | Count elements per page | [Optional] [Defaults to `undefined`] |
| **page** | `number` | Requested page of the ResultSets | [Optional] [Defaults to `undefined`] |
| **count** | `exact`, `none` | How the result is counted: exact (default) or none (no count headers, no count query) | [Optional] [Defaults to `&#39;exact&#39;`] [Enum: exact, none] |
| **after** | `string` | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page | [Optional] [Defaults to `undefined`] |

### Return type

[**Array&lt;FileInformation&gt;**](FileInformation.md)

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


## getFile

> Blob getFile(bucketName, fileId, w, h, fit, format, preset)

File from Bucket

Get File from given Bucket

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { GetFileRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    bucketName: bucketName_example,
    // string | FileId to read
    fileId: fileId_example,
    // number | Image variant (2.11.0, declared buckets with variants): one of the declared widths (optional)
    w: 56,
    // number | Image variant: one of the declared heights (optional)
    h: 56,
    // 'cover' | 'contain' | 'fill' | 'inside' | 'outside' | Image variant: how the image fits w and h (default cover) (optional)
    fit: fit_example,
    // 'webp' | 'avif' | 'jpeg' | 'png' | Image variant: one of the declared formats (optional)
    format: format_example,
    // string | Image variant: a declared preset (no other variant parameters) (optional)
    preset: preset_example,
  } satisfies GetFileRequest;

  try {
    const data = await api.getFile(body);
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
| **bucketName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **fileId** | `string` | FileId to read | [Defaults to `undefined`] |
| **w** | `number` | Image variant (2.11.0, declared buckets with variants): one of the declared widths | [Optional] [Defaults to `undefined`] |
| **h** | `number` | Image variant: one of the declared heights | [Optional] [Defaults to `undefined`] |
| **fit** | `cover`, `contain`, `fill`, `inside`, `outside` | Image variant: how the image fits w and h (default cover) | [Optional] [Defaults to `undefined`] [Enum: cover, contain, fill, inside, outside] |
| **format** | `webp`, `avif`, `jpeg`, `png` | Image variant: one of the declared formats | [Optional] [Defaults to `undefined`] [Enum: webp, avif, jpeg, png] |
| **preset** | `string` | Image variant: a declared preset (no other variant parameters) | [Optional] [Defaults to `undefined`] |

### Return type

**Blob**

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/octet-stream`, `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  * Content-Length -  <br>  * Content-Disposition -  <br>  * Content-Type -  <br>  * cache-control -  <br>  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## getFileInformation

> FileInformation getFileInformation(bucketName, fileId)

FileInformation from Bucket

Get one FileInformation from given Bucket

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { GetFileInformationRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    bucketName: bucketName_example,
    // string | fileId to read
    fileId: fileId_example,
  } satisfies GetFileInformationRequest;

  try {
    const data = await api.getFileInformation(body);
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
| **bucketName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **fileId** | `string` | fileId to read | [Defaults to `undefined`] |

### Return type

[**FileInformation**](FileInformation.md)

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


## getSignedFile

> Blob getSignedFile(token)

Download by Signed Link

The file (or the image variant) of a signed link, without authentication (2.11.0). 403 for a changed or revoked link, 410 for an expired one.

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { GetSignedFileRequest } from '';

async function example() {
  console.log("🚀 Testing  SDK...");
  const api = new FileApi();

  const body = {
    // string | The token of the link
    token: token_example,
  } satisfies GetSignedFileRequest;

  try {
    const data = await api.getSignedFile(body);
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
| **token** | `string` | The token of the link | [Defaults to `undefined`] |

### Return type

**Blob**

### Authorization

No authorization required

### HTTP request headers

- **Content-Type**: Not defined
- **Accept**: `application/octet-stream`, `application/json`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## insertFile

> InsertResponse insertFile(bucketName, file, metaData, fileName)

Insert File

Insert one File in given Bucket

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { InsertFileRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    bucketName: bucketName_example,
    // Blob
    file: BINARY_DATA_HERE,
    // string
    metaData: metaData_example,
    // string | override filename of uploaded file (optional)
    fileName: fileName_example,
  } satisfies InsertFileRequest;

  try {
    const data = await api.insertFile(body);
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
| **bucketName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **file** | `Blob` |  | [Defaults to `undefined`] |
| **metaData** | `string` |  | [Defaults to `undefined`] |
| **fileName** | `string` | override filename of uploaded file | [Optional] [Defaults to `undefined`] |

### Return type

[**InsertResponse**](InsertResponse.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `multipart/form-data`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  -  |
| **400** | Invalid value for: body |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## listFiles

> Array&lt;FileInformation&gt; listFiles(bucketName, filter, sort, projection, rowsPerPage, page, count, after)

Files in Bucket

Get Files paginated from given Bucket

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { ListFilesRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    bucketName: bucketName_example,
    // string | MongoDB filter query, all documents by default (optional)
    filter: {},
    // string | MongoDB sorting (optional)
    sort: {},
    // string | MongoDB projection (optional)
    projection: {},
    // number | Count elements per page (optional)
    rowsPerPage: 100,
    // number | Requested page of the ResultSets (optional)
    page: 1,
    // 'exact' | 'none' | How the result is counted: exact (default) or none (no count headers, no count query) (optional)
    count: exact,
    // string | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page (optional)
    after: ,
  } satisfies ListFilesRequest;

  try {
    const data = await api.listFiles(body);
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
| **bucketName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **filter** | `string` | MongoDB filter query, all documents by default | [Optional] [Defaults to `undefined`] |
| **sort** | `string` | MongoDB sorting | [Optional] [Defaults to `undefined`] |
| **projection** | `string` | MongoDB projection | [Optional] [Defaults to `undefined`] |
| **rowsPerPage** | `number` | Count elements per page | [Optional] [Defaults to `undefined`] |
| **page** | `number` | Requested page of the ResultSets | [Optional] [Defaults to `undefined`] |
| **count** | `exact`, `none` | How the result is counted: exact (default) or none (no count headers, no count query) | [Optional] [Defaults to `&#39;exact&#39;`] [Enum: exact, none] |
| **after** | `string` | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page | [Optional] [Defaults to `undefined`] |

### Return type

[**Array&lt;FileInformation&gt;**](FileInformation.md)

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


## searchFiles

> Array&lt;FileInformation&gt; searchFiles(bucketName, searchRequest, rowsPerPage, page, count, after, filterCaseInsensitive)

Search Files in Bucket

The files of the bucket with a Lucene filter (2.6.0), like the search of documents: filter, sort and projection in the request body (no URL limit), fields of the files collection (filename, length, uploadDate, metadata.*). The operators of FILTER_OPERATORS_DENIED are refused; PAGING_MAX_ROWS applies.

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { SearchFilesRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    bucketName: bucketName_example,
    // SearchRequest
    searchRequest: {"filter":"filename:report* AND metadata.year:2024","sort":["-uploadDate"]},
    // number | Count elements per page (optional)
    rowsPerPage: 100,
    // number | Requested page of the ResultSets (optional)
    page: 1,
    // 'exact' | 'none' | How the result is counted: exact (default) or none (no count headers, no count query) (optional)
    count: exact,
    // string | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page (optional)
    after: ,
    // boolean | true: wildcards and prefixes of the Lucene filter ignore the case. (optional)
    filterCaseInsensitive: true,
  } satisfies SearchFilesRequest;

  try {
    const data = await api.searchFiles(body);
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
| **bucketName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **searchRequest** | [SearchRequest](SearchRequest.md) |  | |
| **rowsPerPage** | `number` | Count elements per page | [Optional] [Defaults to `undefined`] |
| **page** | `number` | Requested page of the ResultSets | [Optional] [Defaults to `undefined`] |
| **count** | `exact`, `none` | How the result is counted: exact (default) or none (no count headers, no count query) | [Optional] [Defaults to `&#39;exact&#39;`] [Enum: exact, none] |
| **after** | `string` | Cursor paging: the x-pagination-next value of the previous page, empty for the first page. The sort always ends with _id; cannot be combined with page | [Optional] [Defaults to `undefined`] |
| **filterCaseInsensitive** | `boolean` | true: wildcards and prefixes of the Lucene filter ignore the case. | [Optional] [Defaults to `false`] |

### Return type

[**Array&lt;FileInformation&gt;**](FileInformation.md)

### Authorization

[httpAuth1](../README.md#httpAuth1), [httpAuth](../README.md#httpAuth), [apiKeyAuth](../README.md#apiKeyAuth)

### HTTP request headers

- **Content-Type**: `application/json`
- **Accept**: `application/json`, `text/plain`


### HTTP response details
| Status code | Description | Response headers |
|-------------|-------------|------------------|
| **200** |  |  * x-pagination-count-rows - count all elements <br>  * x-pagination-rows-per-page - Count elements per page <br>  * x-pagination-current-page - Current page <br>  * x-pagination-count-pages - Count pages <br>  * x-pagination-next - Cursor of the next page (only with the parameter after, missing on the last page) <br>  |
| **400** | Invalid value for: query parameter rowsPerPage, Invalid value for: query parameter page |  -  |
| **0** |  |  * x-error-code - Error Code <br>  * x-error-message - Message of the MongoCampException <br>  * x-error-additional-info - Additional information for the MongoCampException <br>  |

[[Back to top]](#) [[Back to API list]](../README.md#api-endpoints) [[Back to Model list]](../README.md#models) [[Back to README]](../README.md)


## updateFileInformation

> UpdateResponse updateFileInformation(bucketName, fileId, updateFileInformationRequest)

Update FileInformation in Bucket

Replace the metadata and optionally the file name

### Example

```ts
import {
  Configuration,
  FileApi,
} from '';
import type { UpdateFileInformationOperationRequest } from '';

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
  const api = new FileApi(config);

  const body = {
    // string | The name of your MongoDb Collection
    bucketName: bucketName_example,
    // string | fileId to update
    fileId: fileId_example,
    // UpdateFileInformationRequest
    updateFileInformationRequest: ...,
  } satisfies UpdateFileInformationOperationRequest;

  try {
    const data = await api.updateFileInformation(body);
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
| **bucketName** | `string` | The name of your MongoDb Collection | [Defaults to `undefined`] |
| **fileId** | `string` | fileId to update | [Defaults to `undefined`] |
| **updateFileInformationRequest** | [UpdateFileInformationRequest](UpdateFileInformationRequest.md) |  | |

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

