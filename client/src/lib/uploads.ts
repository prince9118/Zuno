import { api } from "./api";
import type { Attachment } from "./types";

/** Matches the server: these are shown inline, everything else is a download. */
export const INLINE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export const isInlineImage = (contentType: string) => INLINE_IMAGE_TYPES.has(contentType);

/** A recorded voice note, as opposed to an audio file someone attached. */
export const isVoiceNote = (a: { contentType: string; duration?: number }) =>
  a.contentType.startsWith("audio/") && a.duration !== undefined;

/** Checked before uploading, so the user hears about it immediately. The server checks again. */
export function checkFile(file: File): string | null {
  const type = file.type || "application/octet-stream";
  const max = isInlineImage(type) ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (file.size === 0) return "That file is empty";
  if (file.size > max) return `Files like this can be at most ${max / 1024 / 1024} MB`;
  return null;
}

/** Width and height of an image, so the chat can reserve its space before it loads. */
export async function imageSize(file: File): Promise<{ width: number; height: number } | undefined> {
  if (!isInlineImage(file.type)) return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return undefined;
  }
}

/**
 * Uploads a file straight to object storage with a presigned URL from our
 * server, then returns the attachment to put in the message.
 *
 * Uses XMLHttpRequest rather than fetch because fetch cannot report upload
 * progress.
 */
export async function uploadFile(
  conversationId: string,
  file: File,
  /** Width and height of a photo, or duration and waveform of a voice note. */
  details: Pick<Attachment, "width" | "height" | "duration" | "waveform">,
  onProgress: (fraction: number) => void,
): Promise<Attachment> {
  const contentType = file.type || "application/octet-stream";
  const { key, url } = await api.requestUpload({ conversationId, name: file.name, contentType, size: file.size });

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("content-type", contentType);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection"));
    xhr.send(file);
  });

  return { key, name: file.name, contentType, size: file.size, ...details };
}

// ---- download links --------------------------------------------------------

const links = new Map<string, { url: string; expiresAt: number }>();
const inFlight = new Map<string, Promise<string>>();

/**
 * A download link for a message's attachment. Links are signed by the server
 * and expire after an hour, so they are cached and refreshed shortly before
 * they run out.
 */
export function attachmentUrl(conversationId: string, messageId: string): Promise<string> {
  const cached = links.get(messageId);
  if (cached && cached.expiresAt - Date.now() > 60_000) return Promise.resolve(cached.url);
  const running = inFlight.get(messageId);
  if (running) return running;

  const request = api
    .attachmentUrl(conversationId, messageId)
    .then(({ url, expiresAt }) => {
      links.set(messageId, { url, expiresAt: new Date(expiresAt).getTime() });
      return url;
    })
    .finally(() => inFlight.delete(messageId));
  inFlight.set(messageId, request);
  return request;
}

/** Local previews of files this tab uploaded, shown while sending and until the real image loads. */
export const localPreviews = new Map<string, string>();

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
