import { z } from "zod";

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
    body: z.string().trim().min(1).max(4000),
  }),
  z.object({ type: z.literal("message.delivered"), conversationId, seq }),
  z.object({ type: z.literal("message.read"), conversationId, seq }),
  z.object({ type: z.literal("typing"), conversationId }),
  // Browsers can't send WebSocket ping frames from JavaScript, so clients use
  // this to check that the connection is still alive.
  z.object({ type: z.literal("ping") }),
]);

export type ClientEvent = z.infer<typeof clientEvent>;

type Message = {
  id: string;
  conversationId: string;
  senderId: string;
  seq: number;
  clientMsgId: string;
  body: string;
  createdAt: Date;
};

export type ServerEvent =
  | { type: "auth.ok"; userId: string }
  // Single grey tick: the server stored the message.
  | { type: "message.ack"; clientMsgId: string; message: Message }
  | { type: "message.new"; message: Message }
  // Double grey tick (delivered) or blue tick (read) from another member.
  | { type: "receipt"; kind: "delivered" | "read"; conversationId: string; userId: string; seq: number }
  | { type: "typing"; conversationId: string; userId: string }
  | { type: "pong" }
  | { type: "error"; code: string; message: string; ref?: string };
