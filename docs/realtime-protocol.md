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
| `message.send` | `conversationId`, `clientMsgId` (UUID you generate), `body` (up to 4000 chars), `attachment?`, `replyToId?` | Send a message. It needs text, an attachment, or both. Upload the file first (see [Photos and files](#photos-and-files)). `replyToId` makes it a reply to another message in the same conversation |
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
| `message.updated` | `message` | A message was edited, deleted or reacted to. Replace your copy if this one's `changeSeq` is higher. Sent only to members who can see the message |
| `receipt` | `kind` (`delivered` or `read`), `conversationId`, `userId`, `seq` | Another member's ✓✓ or blue tick moved up to `seq` |
| `typing` | `conversationId`, `userId` | Another member is typing |
| `pong` | | Answer to `ping` |
| `presence` | `userId`, `online`, `lastSeenAt` | Someone you share a conversation with came online or went offline. Going offline is announced 5 s after their last socket closes, so a page refresh is not announced at all |
| `conversation.updated` | `conversationId` | A group's title, members or roles changed. Fetch `GET /api/conversations/:id` again |
| `conversation.removed` | `conversationId` | You were removed from the group, or left it from another device. Drop it locally |
| `error` | `code`, `message`, `ref?` | `ref` is the `clientMsgId` of the send that failed, if any |

## Messages

```json
{
  "id": "uuid", "conversationId": "uuid", "senderId": "uuid",
  "seq": 7, "clientMsgId": "uuid",
  "kind": "TEXT",
  "body": "hello",
  "meta": null,
  "attachment": null,
  "replyToId": null, "replyTo": null,
  "editedAt": null, "deletedAt": null,
  "changeSeq": 0,
  "reactions": [{ "userId": "uuid", "emoji": "👍" }],
  "createdAt": "2026-12-04T10:22:00.000Z"
}
```

- `replyTo` is a preview of the message this one replies to: `{ id, seq, senderId, kind, body, attachment, deletedAt }`. If the original is from before you joined the conversation, its `body` and `attachment` are empty and it has `unavailable: true`.
- `editedAt` is set once the text has been changed. Only the sender can edit, during the first 15 minutes.
- `deletedAt` is set when the sender deleted it for everyone. The message keeps its `seq`, but `body`, `attachment` and `reactions` are empty.
- `reactions` holds at most one reaction per person, oldest first.
- `changeSeq` is the conversation's change number at the message's last edit, delete or reaction, or 0 if it never changed (see [Catching up on changes](#catching-up-on-changes)).

`kind` is `TEXT` for messages people write and `SYSTEM` for changes to a group, which the server writes into the same timeline. A `SYSTEM` message has an empty `body` and a `meta` object, and its sender is the person who made the change:

| `meta.action` | other fields | example text |
|---|---|---|
| `created` | `title` | Alice created the group "Trip" |
| `added` | `userIds` | Alice added Bob and Cat |
| `removed` | `userIds` | Alice removed Cat |
| `left` | | Bob left |
| `renamed` | `title` | Alice renamed the group to "Goa trip" |

Every `meta` also has `names`: `{ userId: name }` for each person it mentions, captured when it was written. Prefer a person's current name from the member list, and fall back to `names` for people who are no longer in the conversation.

## Photos and files

1. `POST /api/uploads` with `{ conversationId, name, contentType, size }`. The answer is `{ key, url, expiresIn }`.
2. `PUT` the file to `url` within 5 minutes, with the same `Content-Type` header.
3. Send `message.send` with `attachment: { key, name, contentType, size, width?, height?, duration?, waveform? }`. Include `width` and `height` for photos, so other clients can reserve the space before the image loads. For a voice note, include `duration` (seconds, up to 5 minutes) and `waveform` (up to 64 integers from 0 to 31); a client shows an audio attachment with a `duration` as a voice note.

The server compares the stored object with the attachment before storing the message. If it is missing, has a different size or type, or the key isn't one of your uploads for this conversation, you get an `error` with your `clientMsgId` as `ref`, and a mismatching object is deleted.

| Type | Shown | Max size |
|---|---|---|
| `image/jpeg`, `image/png`, `image/gif`, `image/webp` | inline | 10 MB |
| `audio/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg`, `audio/wav` | inline (streams into `<audio>`) | 25 MB |
| anything else | as a file to download | 25 MB |

To display or download an attachment, call `GET /api/conversations/:id/messages/:messageId/attachment`, which returns `{ url, expiresAt }`. The link is valid for an hour. Non-image files are served with `Content-Disposition: attachment`.

## Catching up on changes

New messages are found by `seq`. A change to an older message has no new `seq`, so each conversation also has a change counter. Each edit, delete or reaction takes the next number and stamps it on the message as `changeSeq`. The conversation's latest number is `lastChangeSeq` in `GET /api/conversations`.

1. When you load a chat's messages, remember the `lastChangeSeq` you had **before** the request. Everything up to it is already in what you get back.
2. On `message.updated`, apply the message and move your number forward if it is exactly one higher. A bigger jump means you missed an update: fetch it as in step 3.
3. After reconnecting, call `GET /api/conversations/:id/messages?changedAfter=<n>` page by page. The answer is `{ messages, lastChangeSeq }`: messages in the order they changed, each in its current state. After the last page, set your number to `lastChangeSeq`. Some changes are to messages you can't see, which you never receive, so `lastChangeSeq` is how you know you are up to date.

## Rules for clients

- **Sort messages by `seq`**, never by `createdAt` or the device clock.
- **Retry with the same `clientMsgId`.** If no `message.ack` arrives (for example, because the connection dropped), send the same event again after reconnecting. The server returns the original message and doesn't deliver it twice.
- **Ack what you receive.** Send `message.delivered` when a `message.new` arrives, and `message.read` when the user opens the chat.
- **Never move markers backwards.** A conversation fetched from the server can be older than what you already hold, because it may have been built before your own read receipt arrived. When merging it in, keep the higher `lastSeq`, `lastDeliveredSeq` and `lastReadSeq`.
- **Catch up after reconnecting.** For each conversation, call `GET /api/conversations/:id/messages?after=<seq>`, where `<seq>` is the highest seq you hold *with no gaps below it*. Using the highest seq you hold can skip messages: your own resend may be acked with a higher seq before you have fetched what others sent while you were offline.

## REST endpoints

All require `Authorization: Bearer <token>`, except `GET /api/push/public-key`.

| method | path | purpose |
|---|---|---|
| `GET` | `/api/users/search?q=` | Find people by email or name |
| `GET` | `/api/conversations` | Chat list, most recent first, with `unreadCount` and `lastMessage` |
| `POST` | `/api/conversations/direct` `{ userId }` | Open (or create) the DM with a user |
| `POST` | `/api/conversations/group` `{ title, memberIds }` | Create a group. You become its admin. Up to 100 members |
| `GET` | `/api/conversations/:id` | One conversation. Each member includes `role`, `online`, `lastSeenAt`, their delivered and read markers, and `joinedSeq` (messages up to it were sent before they joined; leave them out of "seen by") |
| `GET` | `/api/search/messages?q=&conversationId=` | Messages containing `q` (2 to 100 characters, any case), newest first, up to 30. Across all your chats, or one. Only messages you can read; never deleted ones |
| `PATCH` | `/api/conversations/:id` `{ title }` | Rename a group (admins only) |
| `POST` | `/api/conversations/:id/members` `{ userIds }` | Add people to a group (admins only). They see messages from this point on, not older history |
| `DELETE` | `/api/conversations/:id/members/:userId` | Remove someone (admins only), or leave when `:userId` is you. If the last admin leaves, the longest-standing member becomes admin. The group is deleted when nobody is left |
| `GET` | `/api/conversations/:id/messages?before=&after=&limit=` | History. `before` pages backwards, `after` catches up. Always ascending by `seq`, and only messages from after you joined |
| `GET` | `/api/conversations/:id/messages?changedAfter=&limit=` | Messages edited, deleted or reacted to after a change number, in the order they changed, plus `lastChangeSeq` |
| `PATCH` | `/api/conversations/:id/messages/:messageId` `{ body }` | Edit your message's text, or a photo's caption. Within 15 minutes of sending |
| `DELETE` | `/api/conversations/:id/messages/:messageId` | Delete your message for everyone. Its file is deleted from storage too |
| `PUT` | `/api/conversations/:id/messages/:messageId/reaction` `{ emoji }` | Set your reaction, replacing any earlier one |
| `DELETE` | `/api/conversations/:id/messages/:messageId/reaction` | Remove your reaction |
| `GET` | `/api/conversations/:id/messages/:messageId/attachment` | A signed download link for a message's file, valid for 1 hour |
| `POST` | `/api/uploads` `{ conversationId, name, contentType, size }` | A presigned upload URL, valid for 5 minutes. `503` if storage isn't configured |
| `GET` | `/api/push/public-key` | The server's VAPID public key, for `pushManager.subscribe()`. `503` if push isn't configured |
| `POST` | `/api/push/subscriptions` `{ endpoint, keys: { p256dh, auth } }` | Save this browser's push subscription (the output of `subscription.toJSON()`) |
| `DELETE` | `/api/push/subscriptions` `{ endpoint }` | Stop push notifications to this browser. Call it on sign-out |

Edits, deletes and reactions answer with `{ message }`, the message as it is now, and send `message.updated` to the other members. A change that changes nothing (the same text, the same emoji) uses no change number and notifies no one. Errors: `403` for someone else's message or an edit after 15 minutes, `400` for a deleted or system message.

Group management errors: `403` if you are a member but not an admin, `404` if you are not a member or the conversation does not exist, `400` for direct chats or invalid input.

## Push notifications

A user gets a push when a message arrives in one of their conversations while they have no open connection on any server instance. The payload, which the service worker receives decrypted, is:

```json
{ "title": "Alice", "body": "are you there?", "conversationId": "uuid", "tag": "uuid", "seq": 12 }
```

In groups, `title` is the group's name and `body` starts with the sender's name. `tag` is the conversation id, so a newer notification for the same chat replaces the older one.
