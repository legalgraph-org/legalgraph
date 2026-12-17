import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";

export interface StoredObject {
  key: string;
  size: number;
  uploaded: Date;
}

/** What the tools do with the bucket. Tests use an in-memory one. */
export interface BlobStore {
  exists(key: string): Promise<boolean>;
  /** Stores an object only if the key is free; false if it was taken. */
  create(key: string, body: Uint8Array | string, contentType: string): Promise<boolean>;
  read(key: string): Promise<{ text: string; version: string } | undefined>;
  /** Replaces exactly the version read before; throws if someone else wrote in between. */
  replace(key: string, body: string, contentType: string, version: string): Promise<void>;
  list(prefix: string): AsyncIterable<StoredObject>;
  remove(key: string): Promise<void>;
}

export const R2_VARIABLES = ["CLOUDFLARE_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"] as const;

export function missingVariables(env: NodeJS.ProcessEnv): string[] {
  return R2_VARIABLES.filter((name) => !env[name]);
}

function hasStatus(error: unknown, ...statuses: number[]): boolean {
  return error instanceof S3ServiceException && statuses.includes(error.$metadata.httpStatusCode ?? 0);
}

/** The bucket named by the environment, over R2's S3-compatible API. Tests pass the address of a fake one. */
export function r2Store(env: NodeJS.ProcessEnv, endpoint?: string): BlobStore {
  const missing = missingVariables(env);
  if (missing.length > 0) {
    throw new Error(`set ${missing.join(", ")}`);
  }
  const client = new S3Client({
    region: "auto",
    endpoint: endpoint ?? `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID!, secretAccessKey: env.R2_SECRET_ACCESS_KEY! },
    maxAttempts: 5,
    // R2 does not implement all of the SDK's default checksums. The signature covers the body's SHA-256.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  const Bucket = env.R2_BUCKET!;

  return {
    async exists(Key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket, Key }));
        return true;
      } catch (error) {
        if (hasStatus(error, 404)) return false;
        throw error;
      }
    },
    async create(Key, Body, ContentType) {
      try {
        await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentType, IfNoneMatch: "*" }));
        return true;
      } catch (error) {
        if (hasStatus(error, 412)) return false;
        throw error;
      }
    },
    async read(Key) {
      try {
        const object = await client.send(new GetObjectCommand({ Bucket, Key }));
        return { text: await object.Body!.transformToString("utf-8"), version: object.ETag! };
      } catch (error) {
        if (hasStatus(error, 404)) return undefined;
        throw error;
      }
    },
    async replace(Key, Body, ContentType, IfMatch) {
      await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentType, IfMatch }));
    },
    async *list(Prefix) {
      let ContinuationToken: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken }));
        for (const object of page.Contents ?? []) {
          yield { key: object.Key!, size: object.Size!, uploaded: object.LastModified! };
        }
        ContinuationToken = page.NextContinuationToken;
      } while (ContinuationToken);
    },
    async remove(Key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key }));
    },
  };
}
