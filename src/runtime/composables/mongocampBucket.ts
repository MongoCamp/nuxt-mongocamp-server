import type { DeleteResponse, FileInformation, FileLink, InsertResponse, UpdateResponse } from '../api'
import { useMongocampApi } from './mongocampApi'
import { useMongocampUrl } from './mongocampUrl'

/** The parameters of an image variant of a declared bucket with `variants` (2.11.0). */
export interface FileVariant {
  w?: number
  h?: number
  fit?: 'cover' | 'contain' | 'fill' | 'inside' | 'outside'
  format?: 'webp' | 'avif' | 'jpeg' | 'png'
  preset?: string
}

/** A file with the metadata type of its bucket. */
export type BucketFile<M> = Omit<FileInformation, 'metadata'> & { metadata: M }

type MetadataOf<N extends string> = N extends keyof MongocampBuckets ? MongocampBuckets[N] : Record<string, unknown>

/**
 * The files of a bucket (2.11.0) with the metadata type of its declaration (`server/mongocamp/buckets/<name>.ts`):
 *
 *   const avatars = useMongocampBucket('avatars')
 *   const { insertedIds } = await avatars.upload(file, { metadata: { alt: 'me' } })
 *   const src = await avatars.link(insertedIds[0], { expiresIn: '1h', variant: { w: 320, format: 'webp' } })
 */
export function useMongocampBucket<N extends string>(name: N) {
  const { fileApi } = useMongocampApi()
  type M = MetadataOf<N>
  const typed = (file: FileInformation) => file as unknown as BucketFile<M>
  return {
    name,
    list: async (options: { filter?: Record<string, unknown>, rowsPerPage?: number, page?: number } = {}) =>
      (await fileApi.findFiles({ bucketName: name, mongoFindRequest: { filter: options.filter ?? {}, sort: {}, projection: {} }, rowsPerPage: options.rowsPerPage, page: options.page })).map(typed),
    info: async (fileId: string) => typed(await fileApi.getFileInformation({ bucketName: name, fileId })),
    /** Uploads a file; the metadata is checked by the schema of the bucket (400), the content by its types (415) and size (413). */
    upload: (file: Blob, options: { fileName?: string, metadata?: M } = {}): Promise<InsertResponse> =>
      fileApi.insertFile({ bucketName: name, file, metaData: JSON.stringify(options.metadata ?? {}), fileName: options.fileName }),
    update: (fileId: string, changes: { filename?: string, metadata?: M }): Promise<UpdateResponse> =>
      fileApi.updateFileInformation({ bucketName: name, fileId, updateFileInformationRequest: changes as { filename?: string, metadata?: Record<string, unknown> } }),
    remove: (fileId: string): Promise<DeleteResponse> => fileApi.deleteFile({ bucketName: name, fileId }),
    /** A signed, expiring URL that downloads the file (or a variant) without authentication, e.g. for `<img src>`. */
    link: async (fileId: string, options: { expiresIn?: number | string, variant?: FileVariant } = {}): Promise<string> =>
      fileLink(name, fileId, options),
  }
}

/** A signed, expiring download URL of a file (2.11.0): `POST …/files/{id}/link`, answered as an absolute URL of the API. */
export async function fileLink(bucketName: string, fileId: string, options: { expiresIn?: number | string, variant?: FileVariant } = {}): Promise<string> {
  const { fileApi } = useMongocampApi()
  const link: FileLink = await fileApi.createFileLink({
    bucketName,
    fileId,
    fileLinkRequest: { ...(options.expiresIn !== undefined ? { expiresIn: options.expiresIn } : {}), ...(options.variant !== undefined ? { variant: { ...options.variant } } : {}) },
  })
  return `${useMongocampUrl().replace(/\/$/, '')}${link.url}`
}
