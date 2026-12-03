/** Error codes of the API (`mongocamp-library/.../exception/ErrorCodes.scala`), sent in `ErrorDescription.code` and `x-error-code`. */
export const ErrorCodes = {
  /** A request that could not be decoded (body, query or header with an invalid value). */
  decodeFailure: 4001,
  emptyBatch: 4002,
  emptyFilter: 4003,
  ambiguousFilter: 4004,
  filterNotSupported: 4005,
  invalidIndexKey: 4006,
  invalidCollectionName: 4007,
  invalidImportLine: 4008,
  invalidCollectionOptions: 4009,
  /** A document that a schema or a before-hook refuses; `ErrorDescription.issues` names the fields (the validator of MongoDB answers 121). */
  validationFailed: 4010,
  collectionExists: 4091,
  /** A write based on an outdated version of a versioned document (2.3.0); `ErrorDescription.current` is the stored document. */
  versionConflict: 4092,
  /** A versioned collection with `required: true` got a write without version (2.3.0). */
  versionRequired: 4281,
  badInsertRequest: 4401,
  idMissingForReplace: 4402,

  authMethodNotImplemented: 5001,
  mvnRepositoryConfigurationInvalid: 5002,
  /** Live updates need change streams: a replica set or a sharded cluster (2.3.0). */
  changeStreamsUnsupported: 5011,
  /** Transactions (2.10.0, `server.transaction()`, `POST /batch` atomic) need a replica set or a sharded cluster. */
  transactionsUnsupported: 5012,

  unauthorizedUser: 4011,
  unauthorizedUserForOtherUser: 4012,

  /** 413 (2.6.0): the body is greater than `BODY_MAX_BYTES`. */
  bodyTooLarge: 4131,
  /** 413 (2.6.0): the uploaded file is greater than `GRIDFS_UPLOAD_MAX_BYTES`. */
  uploadTooLarge: 4132,
  /** 413 (2.6.0): the import is greater than `IMPORT_MAX_BYTES`. */
  importTooLarge: 4133,
  /** 413 (2.10.0): a batch with more than 1000 operations. */
  batchTooLarge: 4134,

  forbiddenStage: 4031,
  forbiddenCollectionInStage: 4032,
  /** 403 (2.10.0): an access rule or a field rule of a declared collection refuses the request. */
  accessDenied: 4033,

  jobAlreadyAdded: 4121,
  jobCouldNotUpdated: 4122,
  jobCouldNotFound: 4041,
  jobClassNotFound: 4042,
} as const
