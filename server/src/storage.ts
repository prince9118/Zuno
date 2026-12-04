import { S3Client } from "bun";

/**
 * Object storage for images and files: any S3-compatible service (SeaweedFS in
 * docker-compose, AWS S3 or Cloudflare R2 in production).
 *
 * Two clients, because the server and the browser may reach storage at
 * different addresses (inside Docker, the server uses http://s3:8333 while the
 * browser uses http://localhost:9000). A presigned URL is only valid for the
 * host it was signed for, so URLs for browsers are signed with the public one.
 * Signing is a local HMAC computation: it makes no network request.
 */

const env = process.env;
export const storageEnabled = Boolean(env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);

function client(endpoint: string | undefined) {
  return new S3Client({
    endpoint,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    region: env.S3_REGION || "us-east-1",
  });
}

const internal = storageEnabled ? client(env.S3_ENDPOINT) : null;
const publicSigner = storageEnabled ? client(env.S3_PUBLIC_ENDPOINT || env.S3_ENDPOINT) : null;

const UPLOAD_URL_TTL_S = 5 * 60;
const DOWNLOAD_URL_TTL_S = 60 * 60;

export function uploadUrl(key: string, contentType: string) {
  return {
    url: publicSigner!.presign(key, { method: "PUT", expiresIn: UPLOAD_URL_TTL_S, type: contentType }),
    expiresIn: UPLOAD_URL_TTL_S,
  };
}

/**
 * A short-lived download link. Files that aren't shown inline are sent with
 * "Content-Disposition: attachment", so the browser downloads them instead of
 * rendering them (an uploaded .html file must never run as a page).
 */
export function downloadUrl(key: string, options: { fileName: string; inline: boolean }) {
  const safeName = options.fileName.replace(/["\\\r\n]/g, "_");
  return {
    url: publicSigner!.presign(key, {
      expiresIn: DOWNLOAD_URL_TTL_S,
      ...(!options.inline && { contentDisposition: `attachment; filename="${safeName}"` }),
    }),
    expiresAt: new Date(Date.now() + DOWNLOAD_URL_TTL_S * 1000),
  };
}

/** Size and type of an uploaded object, or null if nothing is there. */
export async function inspect(key: string) {
  try {
    const stat = await internal!.stat(key);
    return { size: stat.size, contentType: stat.type };
  } catch {
    return null;
  }
}

export async function remove(key: string) {
  await internal!.delete(key).catch(() => {});
}
