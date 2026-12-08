import { z } from "zod";
import { attachmentSchema } from "../services/uploads";

// Every WebSocket frame is a JSON object with a `type`. Validating incoming
// frames with zod means a malformed or malicious frame can never reach the
// service layer.

const seq = z.number().int().nonnegative();
const conversationId = z.uuid();

export const clientEvent = z.discriminatedUnion("type", [
  // Must be the first frame after connecting. Browsers cannot set an
  // Authorization header on a WebSocket, and a token in the URL ends up in logs.
  z.object({ type: z.literal("auth"), token: z.string().min(1) }),
  z.object({
    type: z.literal("message.send"),
    conversationId,
    clientMsgId: z.uuid(),
    // May be empty when there is an attachment (a photo with no caption).
    body: z.string().trim().max(4000).default(""),
    attachment: attachmentSchema.optional(),
    replyToId: z.uuid().optional(),
  }),
  z.object({ type: z.literal("message.delivered"), conversationId, seq }),
  z.object({ type: z.literal("message.read"), conversationId, seq }),
  z.object({ type: z.literal("typing"), conversationId }),
  // Browsers can't send WebSocket ping frames from JavaScript, so clients use
  // this to check that the connection is still alive.
  z.object({ type: z.literal("ping") }),
]);

export type ClientEvent = z.infer<typeof clientEvent>;

export type WireMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  seq: number;
  clientMsgId: string;
  kind: "TEXT" | "SYSTEM";
  body: string;
  meta: unknown;
  attachment: unknown;
  replyToId: string | null;
  editedAt: Date | null;
  deletedAt: Date | null;
  changeSeq: number;
  reactions: { userId: string; emoji: string }[];
  replyTo: unknown;
  createdAt: Date;
};

export type ServerEvent =
  | { type: "auth.ok"; userId: string }
  // Single grey tick: the server stored the message.
  | { type: "message.ack"; clientMsgId: string; message: WireMessage }
  | { type: "message.new"; message: WireMessage }
  // A message was edited, deleted or reacted to. Carries the whole message,
  // with its new changeSeq; the client replaces its copy.
  | { type: "message.updated"; message: WireMessage }
  // Double grey tick (delivered) or blue tick (read) from another member.
  | { type: "receipt"; kind: "delivered" | "read"; conversationId: string; userId: string; seq: number }
  | { type: "typing"; conversationId: string; userId: string }
  | { type: "pong" }
  // Someone you share a conversation with came online or went offline.
  | { type: "presence"; userId: string; online: boolean; lastSeenAt: Date | null }
  // Title, members or roles changed: fetch GET /api/conversations/:id again.
  | { type: "conversation.updated"; conversationId: string }
  // You were removed from (or left) a conversation.
  | { type: "conversation.removed"; conversationId: string }
  | { type: "error"; code: string; message: string; ref?: string };
