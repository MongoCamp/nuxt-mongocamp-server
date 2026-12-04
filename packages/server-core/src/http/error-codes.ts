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

  /** 415 (2.11.0): the content of an upload is not one of the types of a declared bucket (`mimeTypes`). */
  unsupportedMediaType: 4151,
  /** 415 (2.11.0): an image variant of a file that is no image. */
  noImage: 4152,
  /** 403 (2.11.0): a signed file link whose signature does not match (changed, or revoked by a new salt). */
  invalidFileLink: 4034,
  /** 410 (2.11.0): a signed file link that expired. */
  fileLinkExpired: 4101,
  /** 501 (2.11.0): a feature needs an optional dependency that is not installed (`sharp`, `@opentelemetry/api`). */
  dependencyMissing: 5013,
  /** 429 (2.11.0): too many requests or failed logins (`RATE_LIMIT_*`); `Retry-After` says when to try again. */
  rateLimited: 4291,
  /** 503 (3.0.0): the image variants of the server are busy (at most `MaxParallelRenders` at once); `Retry-After` 1. */
  renderBusy: 5031,
  /** 409 (3.0.0): another user has this e-mail address or linked identity. */
  duplicateUser: 4093,
  /** 409 (3.1.0): a queued job that is running cannot be deleted. */
  jobRunning: 4094,
  /** 401 (3.0.0): the user is disabled (`disabled: true`). */
  userDisabled: 4013,
  /** 401 (3.0.0): a refresh token that was exchanged before; the session is revoked. */
  refreshTokenReused: 4014,
  /** 400 (3.0.0): a token of an auth flow (verification, reset, invitation, magic link) that is used, expired or unknown. */
  invalidAuthToken: 4403,
  /** 403 (3.0.0): login of a user with an unverified e-mail address (`AUTH_REQUIRE_VERIFIED_EMAIL`). */
  emailNotVerified: 4035,
} as const
