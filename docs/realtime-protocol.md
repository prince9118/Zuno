# Zuno real-time protocol

Clients connect to `ws://<host>/ws`. Every frame is a JSON object with a `type`.

## Connecting

1. Open the socket.
2. Within 5 seconds, send `{ "type": "auth", "token": "<JWT from /api/auth/login>" }`.
3. Wait for `{ "type": "auth.ok", "userId": "..." }`.

A socket that sends anything else first, sends an invalid token or stays silent is closed with code `4001`.

The server pings every 30 seconds to drop dead clients; browsers answer these automatically. Browsers cannot send pings themselves, so clients send a `ping` event (every 25 seconds in the web client) and treat the connection as dead if no `pong` arrives within 10 seconds.

## Client → server

| type | fields | meaning |
|---|---|---|
| `message.send` | `conversationId`, `clientMsgId` (UUID you generate), `body` (1–4000 chars) | Send a message |
| `message.delivered` | `conversationId`, `seq` | This device has received messages up to `seq` |
| `message.read` | `conversationId`, `seq` | The user has seen messages up to `seq` (also counts as delivered) |
| `typing` | `conversationId` | The user is typing. Send at most once every 2–3 seconds |
| `ping` | | Checks the connection is alive. The server answers `pong` |

Clients may send at most 10 events per second (bursts of up to 20 are allowed).

## Server → client

| type | fields | meaning |
|---|---|---|
| `message.ack` | `clientMsgId`, `message` | Your message is stored (✓). `message.seq` is its position |
| `message.new` | `message` | A new message in one of your conversations |
| `receipt` | `kind` (`delivered` or `read`), `conversationId`, `userId`, `seq` | Another member's ✓✓ or blue tick moved up to `seq` |
| `typing` | `conversationId`, `userId` | Another member is typing |
| `pong` | | Answer to `ping` |
| `error` | `code`, `message`, `ref?` | `ref` is the `clientMsgId` of the send that failed, if any |

## Rules for clients

- **Sort messages by `seq`**, never by `createdAt` or the device clock.
- **Retry with the same `clientMsgId`.** If no `message.ack` arrives (for example, because the connection dropped), send the same event again after reconnecting. The server returns the original message and doesn't deliver it twice.
- **Ack what you receive.** Send `message.delivered` when a `message.new` arrives, and `message.read` when the user opens the chat.
- **Catch up after reconnecting.** For each conversation, call `GET /api/conversations/:id/messages?after=<seq>`, where `<seq>` is the highest seq you hold *with no gaps below it*. Using the highest seq you hold can skip messages: your own resend may be acked with a higher seq before you have fetched what others sent while you were offline.

## REST endpoints

All require `Authorization: Bearer <token>`.

| method | path | purpose |
|---|---|---|
| `GET` | `/api/users/search?q=` | Find people by email or name |
| `GET` | `/api/conversations` | Chat list, most recent first, with `unreadCount` and `lastMessage` |
| `POST` | `/api/conversations/direct` `{ userId }` | Open (or create) the DM with a user |
| `GET` | `/api/conversations/:id` | One conversation |
| `GET` | `/api/conversations/:id/messages?before=&after=&limit=` | History. `before` pages backwards, `after` catches up. Always ascending by `seq` |
