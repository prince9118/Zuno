import { z } from "zod";
import { prisma } from "../db";
import { HttpError, badRequest, notFound } from "../errors";
import * as storage from "../storage";
import { assertMember } from "./conversations";

/**
 * Images and files.
 *
 *   1. POST /api/uploads → the server checks membership, type and size and
 *      returns a presigned PUT URL valid for 5 minutes.
 *   2. The browser uploads the file straight to storage with that URL.
 *   3. The client sends a normal message.send with an `attachment`. Before
 *      storing the message, the server looks at the object itself.
 *
 * Step 3 matters: a presigned URL does not limit what is uploaded. Someone can
 * ask for a URL for a 1 KB PNG and upload 2 GB of something else. Only the
 * stored object can be trusted, so its size and type must match what was
 * declared and allowed, or the object is deleted and the message refused.
 */

/** Shown inline in the chat. Everything else is offered as a download. */
export const INLINE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
/**
 * Audio a browser can play. Served inline, like photos, so a voice note can
 * stream into an <audio> element. None of these can run code when opened.
 */
export const INLINE_AUDIO_TYPES = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"]);
/** Voice notes are recorded for at most this long. */
export const MAX_VOICE_SECONDS = 5 * 60;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export const attachmentSchema = z.object({
  key: z.string().min(1).max(500),
  name: z.string().trim().min(1).max(200),
  contentType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/, "Invalid content type").max(100),
  size: z.number().int().positive(),
  width: z.number().int().positive().max(20_000).optional(),
  height: z.number().int().positive().max(20_000).optional(),
  // Voice notes. Measured by the recording browser: recorded WebM files often
  // have no duration in their header, so players can't tell how long they are.
  duration: z.number().positive().max(MAX_VOICE_SECONDS + 5).optional(),
  // Loudness over time, for drawing the note without downloading it: up to 64
  // bars, each 0 to 31.
  waveform: z.array(z.number().int().min(0).max(31)).max(64).optional(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

function assertStorage() {
  if (!storage.storageEnabled) throw new HttpError(503, "File uploads are not configured on this server", "unavailable");
}

function maxBytesFor(contentType: string) {
  return INLINE_IMAGE_TYPES.has(contentType) ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
}

function assertAllowed(contentType: string, size: number) {
  const max = maxBytesFor(contentType);
  if (size > max) throw badRequest(`Files of this type can be at most ${max / 1024 / 1024} MB`);
}

/** Keeps a readable file name for the key, without anything path-like. */
function safeFileName(name: string) {
  const cleaned = name.replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, " ").trim().slice(-100);
  return cleaned.replace(/^\.+/, "") || "file";
}

const keyPrefix = (conversationId: string, userId: string) => `conversations/${conversationId}/${userId}/`;

export async function createUpload(
  userId: string,
  input: { conversationId: string; name: string; contentType: string; size: number },
) {
  assertStorage();
  await assertMember(userId, input.conversationId);
  assertAllowed(input.contentType, input.size);

  const key = `${keyPrefix(input.conversationId, userId)}${crypto.randomUUID()}/${safeFileName(input.name)}`;
  return { key, ...storage.uploadUrl(key, input.contentType) };
}

/** Checks an attachment against the object actually stored, before a message refers to it. */
export async function verifyAttachment(userId: string, conversationId: string, attachment: Attachment) {
  assertStorage();
  // Only your own uploads, for this conversation.
  if (!attachment.key.startsWith(keyPrefix(conversationId, userId))) throw badRequest("Invalid attachment");
  assertAllowed(attachment.contentType, attachment.size);

  const stored = await storage.inspect(attachment.key);
  if (!stored) throw badRequest("The file was not uploaded");

  const storedType = stored.contentType.split(";")[0].trim().toLowerCase();
  if (stored.size !== attachment.size || storedType !== attachment.contentType.toLowerCase()) {
    await storage.remove(attachment.key);
    throw badRequest("The uploaded file does not match what was declared");
  }
}

/** A short-lived download link, for members allowed to see that message. */
export async function attachmentDownload(userId: string, conversationId: string, messageId: string) {
  assertStorage();
  const { joinedSeq } = await assertMember(userId, conversationId);
  const message = await prisma.message.findFirst({
    where: { id: messageId, conversationId, seq: { gt: joinedSeq } },
    select: { attachment: true },
  });
  const attachment = message?.attachment as Attachment | null | undefined;
  if (!attachment) throw notFound("Attachment");
  return storage.downloadUrl(attachment.key, {
    fileName: attachment.name,
    inline: INLINE_IMAGE_TYPES.has(attachment.contentType) || INLINE_AUDIO_TYPES.has(attachment.contentType),
  });
}
