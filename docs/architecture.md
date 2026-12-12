# Zuno architecture

This document explains how Zuno is built and why: the parts of the system, how a message travels, and what guarantees the design gives. For the exact WebSocket messages, see [realtime-protocol.md](realtime-protocol.md).

## Contents

1. [Goals](#1-goals)
2. [System overview](#2-system-overview)
3. [Repository layout](#3-repository-layout)
4. [Data model](#4-data-model)
5. [Life of a message](#5-life-of-a-message)
6. [Delivery guarantees](#6-delivery-guarantees)
7. [Client sync: offline, reconnects and gaps](#7-client-sync-offline-reconnects-and-gaps)
8. [Presence and last seen](#8-presence-and-last-seen)
9. [Group chats](#9-group-chats)
10. [Running several server instances](#10-running-several-server-instances)
11. [Photos and files](#11-photos-and-files)
12. [Push notifications](#12-push-notifications)
13. [Security](#13-security)
14. [Limits](#14-limits)
15. [Testing](#15-testing)
16. [Design decisions](#16-design-decisions)
17. [Known limitations and roadmap](#17-known-limitations-and-roadmap)

---

## 1. Goals

A messenger has to get three things right, and every part of the design serves one of them:

1. **Real-time delivery.** The server pushes messages to online users the moment they are sent, over a connection that stays open.
2. **Store and forward.** A message sent to someone who is offline is kept and handed over when they come back. Nothing is lost when a connection drops, in either direction.
3. **Agreed state.** Sender and recipient agree on the order of messages and on whether each one was delivered and read (the ✓, ✓✓ and blue ticks).

## 2. System overview

```mermaid
flowchart LR
    subgraph Browser
        UI[React UI] --> Store[Zustand store]
        Store --> Socket[ChatSocket]
        Store --> Api[API client]
    end

    subgraph Server["Server instances (Bun), any number"]
        Express[Express REST API]
        WS[WebSocket server /ws]
        Services[Services: conversations, messages, groups, uploads, push]
        Hub[Hub: this instance's sockets]
        Express --> Services
        WS --> Services
        WS --- Hub
    end

    DB[(PostgreSQL)]
    Redis[(Redis: Pub/Sub + presence)]
    S3[(S3-compatible storage)]
    PushSvc[Browser push service]
    SW[Service worker]

    Api -- "HTTPS: /api/*" --> Express
    Socket -- "WebSocket: /ws" --> WS
    Services -- Prisma --> DB
    Hub <--> Redis
    Store -- "PUT / GET with presigned URLs" --> S3
    Services -- "check uploaded objects" --> S3
    Services -- "Web Push" --> PushSvc
    PushSvc --> SW
```

The system uses two channels, each for what it is good at:

| Channel | Used for | Why |
|---|---|---|
| **REST** (`/api/*`) | Sign-in, the chat list, opening a chat, message history, catch-up after reconnecting | Request/response data that can be cached, paginated and retried safely |
| **WebSocket** (`/ws`) | Sending messages, live delivery, receipts, typing, heartbeats | The server needs to push to the client without being asked |
| **Object storage** (presigned URLs) | Uploading and downloading photos and files | File bytes go straight between the browser and storage, never through our server or the WebSocket |
| **Web Push** | Notifying people who don't have the app open | The only way to reach a browser with no open connection |

In development, Vite serves the client on port 5173 and forwards `/api` and `/ws` to the server on port 4000. The browser therefore talks to a single origin, so no CORS setup is needed, and the client uses the same relative URLs in development and production.

### Server layers

```
routes/ and realtime/server.ts   transport: parse and validate input, shape output
        │
services/                        business rules: membership checks, sequencing, receipts
        │
Prisma → PostgreSQL              storage
```

REST routes and WebSocket handlers both call the same service functions. A rule such as "only members can send to a conversation" is written once and enforced on both channels.

## 3. Repository layout

```
server/
  prisma/schema.prisma           data model
  prisma/migrations/             SQL migrations
  src/index.ts                   starts HTTP + WebSocket on one port
  src/app.ts                     Express app, routes, error handler
  src/auth.ts                    JWT sign and verify
  src/storage.ts                 S3 client: presigned URLs, checking and deleting objects
  src/push.ts                    Web Push sender (VAPID)
  src/context.ts                 hubOf(req): the hub, for REST routes
  src/routes/                    auth, users, conversations, uploads, push (REST)
  src/services/                  conversations, messages, groups, uploads, push (business rules)
  src/realtime/protocol.ts       zod schemas for every WebSocket event
  src/realtime/server.ts         auth, heartbeat, rate limiting, event handlers
  src/realtime/hub.ts            this instance's sockets; Bus and PresenceStore interfaces, in-memory versions
  src/realtime/redis.ts          Redis versions: Pub/Sub bus, presence in sorted sets
  src/realtime/presence.ts       online / last seen, with a grace period
  docker-compose.yml             Postgres, Redis, SeaweedFS (S3) and the server
  tests/                         end-to-end tests: chat, groups, presence, scaling, media, push

client/
  src/lib/api.ts                 REST client
  src/lib/socket.ts              WebSocket: reconnect, backoff, heartbeat
  src/lib/store.ts               app state, event handling, outbox, catch-up
  src/lib/messages.ts            pure logic: merging, gaps, ticks, unread counts, system message text
  src/lib/uploads.ts             uploads with progress, cached download links
  src/lib/push.ts                service worker registration, subscribing to push
  src/components/                AuthScreen, Sidebar, ChatWindow, AttachmentView, GroupInfo, ...
  public/sw.js                   service worker: shows notifications, opens chats

e2e/
  tests/                         Playwright browser tests in real Chrome

docs/
  architecture.md                this document
  realtime-protocol.md           WebSocket and REST reference
```

## 4. Data model

```mermaid
erDiagram
    User ||--o{ ConversationMember : "belongs to"
    Conversation ||--o{ ConversationMember : has
    Conversation ||--o{ Message : contains
    User ||--o{ Message : sends
    User ||--o{ PushSubscription : "gets pushes on"

    User {
        uuid id PK
        string email UK
        string name
        string passwordHash
        datetime lastSeenAt
    }
    Conversation {
        uuid id PK
        enum type "DIRECT or GROUP"
        string directKey UK "DIRECT only"
        int lastSeq "last seq handed out"
    }
    ConversationMember {
        uuid conversationId PK
        uuid userId PK
        enum role
        int lastDeliveredSeq
        int lastReadSeq
        int joinedSeq "sees messages after this"
        datetime pinnedAt "null when not pinned"
        datetime mutedUntil "null when not muted"
        datetime archivedAt "null when not archived"
    }
    Message {
        uuid id PK
        uuid conversationId
        uuid senderId
        int seq "unique per conversation"
        string clientMsgId "unique per sender"
        enum kind "TEXT or SYSTEM"
        string body
        json meta "SYSTEM only"
        json attachment "photo or file, optional"
    }
    PushSubscription {
        uuid id PK
        uuid userId
        string endpoint UK
        string p256dh
        string auth
    }
```

What each design choice is for:

- **One model for DMs and groups.** A direct chat is a conversation with two members. Groups need no separate tables or code paths.
- **`directKey`** holds both user ids, sorted and joined (`"<smaller>:<larger>"`). Its unique constraint guarantees at most one DM between two people, even if both open the chat at the same moment.
- **`Message.seq`** is the message's position in its conversation, assigned by the server. `@@unique([conversationId, seq])` enforces it, and the same index serves history pagination.
- **`Message.clientMsgId`** is generated by the client before sending. `@@unique([senderId, clientMsgId])` makes sending idempotent (see [6.2](#62-no-duplicates-idempotent-sends)).
- **`lastDeliveredSeq` and `lastReadSeq`** are per-member markers that only move forward. Instead of storing a status on every message for every recipient, one pair of numbers per member describes all of them:
  - message *n* is delivered to a member when `lastDeliveredSeq ≥ n`
  - it is read when `lastReadSeq ≥ n`
  - unread count = `Conversation.lastSeq − lastReadSeq`

  Marking a whole chat as read is therefore one row update, however many messages it covers.
- **`pinnedAt`, `mutedUntil` and `archivedAt`** are the member's own settings for the chat, so they live on the membership row, not the conversation: Alice muting a group changes nothing for Bob. `PATCH /api/conversations/:id/settings` changes them (`{ pinned, mute: "8h" | "1w" | "always" | null, archived }`) and sends `conversation.updated` to that member only, so their other tabs refetch. Muting "always" is stored as the year 9999, so "is it muted?" is one comparison (`mutedUntil > now`) in SQL and in the client. At most 3 chats can be pinned; archiving unpins. Archived chats stay archived when new messages arrive.
- **`joinedSeq`** is the conversation's `lastSeq` when the member joined. History queries return only messages after it, so people added to a group see nothing from before they joined (see [9](#9-group-chats)).
- **`Message.kind` and `meta`**: group changes ("Alice added Bob") are stored as `SYSTEM` messages in the same seq timeline as normal messages (see [9.2](#92-changes-are-messages)).
- **`User.lastSeenAt`** is written when a user's last connection closes (see [8](#8-presence-and-last-seen)).
- **`Message.attachment`** describes a photo or file in object storage: its key, name, type, size and, for photos, width and height. The bytes are never in the database (see [11](#11-photos-and-files)).
- **Message search** uses a trigram index on `Message.body` (`pg_trgm`, GIN). A B-tree index can't help with `ILIKE '%word%'`, because the word can be anywhere in the text. A trigram index stores every three-letter piece of each body, so Postgres can narrow the candidates to messages containing all the pieces of the search before checking them. Search ([search.ts](../server/src/services/search.ts)) follows the same rules as reading a chat: your conversations only, messages after your `joinedSeq` only, never deleted or system messages. Prisma's `contains` doesn't escape `%` and `_`, so the server does it; otherwise "50%" would also match "50 percent". Picking a result opens the chat and pages back through history until the message is loaded, then scrolls to it.
- **`PushSubscription`** is one browser that accepted notifications. The endpoint is unique, so a browser belongs to one user at a time (see [12](#12-push-notifications)).

## 5. Life of a message

```mermaid
sequenceDiagram
    autonumber
    participant A as Alice (client)
    participant S as Server
    participant DB as PostgreSQL
    participant B as Bob (client)

    A->>A: Show bubble as pending 🕓<br/>(clientMsgId = new UUID)
    A->>S: message.send {conversationId, clientMsgId, body}
    S->>DB: Check Alice is a member
    S->>DB: BEGIN; lastSeq += 1; INSERT message (seq); COMMIT
    S-->>A: message.ack {message}  → ✓
    S-->>B: message.new {message}
    B->>S: message.delivered {seq}
    S->>DB: Bob's lastDeliveredSeq = seq
    S-->>A: receipt delivered  → ✓✓
    Note over B: Bob opens the chat
    B->>S: message.read {seq}
    S->>DB: Bob's lastReadSeq = seq
    S-->>A: receipt read  → blue ✓✓
```

1. The client shows the message straight away as pending (optimistic UI), keyed by its `clientMsgId`.
2. The server checks membership, gives the message the next `seq` inside a transaction, and acks the sender. The pending bubble becomes a stored one: the client matches the ack to the bubble by `clientMsgId`.
3. Every socket of every member receives `message.new`, including the sender's other tabs and devices (but not the socket that sent it).
4. Each recipient device answers `message.delivered`, and sends `message.read` once the user has the chat open and the tab visible.
5. Receipts move the member's marker forward, and the server passes them on to the other members, whose ticks update.

## 6. Delivery guarantees

### 6.1 Ordering

**Clients sort by `seq` and never by timestamps.** Device clocks are wrong surprisingly often, and two messages can share a millisecond.

`seq` comes from `Conversation.lastSeq`, incremented inside the transaction that inserts the message ([messages.ts](../server/src/services/messages.ts)). The `UPDATE … SET lastSeq = lastSeq + 1` locks the conversation row until the transaction commits, so concurrent senders queue up and each gets a distinct, gap-free number.

A second ordering risk sits on the server itself: WebSocket frames are handled asynchronously. If two frames from one socket were handled at the same time, the second could commit first. Each connection therefore keeps a promise queue (`conn.queue`), so its frames are handled one at a time, in the order they arrived.

### 6.2 No duplicates: idempotent sends

Networks fail in an ambiguous way: if the connection drops after the client sent a message but before the ack arrived, the client cannot know whether the server stored it. The only safe move is to send it again. That is **at-least-once delivery**, and it needs deduplication to be safe:

- The client creates `clientMsgId` **once**, when the user presses send, and reuses it on every retry.
- The server looks up `(senderId, clientMsgId)` first. If the message is already stored, it returns the stored message, acks it again, and does **not** deliver it a second time.
- If two copies of a retry race past that lookup at the same moment, the unique constraint lets only one insert through. The other gets Prisma error `P2002`, and the server answers with the stored message.

At-least-once delivery plus deduplication gives the effect of exactly-once delivery, which networks cannot provide on their own.

### 6.3 Concurrent chat creation

When two people open a DM with each other at the same moment, both requests can find no existing chat and both try to insert one. Prisma's `upsert` does not prevent this, because it also reads first and inserts second. The `directKey` unique constraint stops the duplicate, and the losing request catches `P2002` and loads the chat that won ([conversations.ts](../server/src/services/conversations.ts)).

The general pattern used in both places: **let the database's unique constraint decide the race, then recover from the conflict.** Application-level "check, then insert" is never enough on its own.

### 6.4 Receipts only move forward

Receipt updates are written as `UPDATE … WHERE lastReadSeq < :seq`. A late or repeated receipt can never move a marker backwards, and receipts may arrive in any order. The server also caps the value at `Conversation.lastSeq`, so a client cannot mark messages that do not exist yet. A read receipt also moves the delivered marker, because a message you have read must have been delivered.

## 7. Client sync: offline, reconnects and gaps

### 7.1 The socket ([socket.ts](../client/src/lib/socket.ts))

```mermaid
stateDiagram-v2
    [*] --> Connecting: start()
    Connecting --> Online: auth.ok
    Connecting --> Offline: closed / failed
    Online --> Offline: closed, no pong, or browser offline event
    Offline --> Connecting: backoff timer, or browser online event
    Offline --> [*]: close code 4001 (bad token) → sign out
```

- **Authentication** is the first frame (`{type: "auth", token}`), because browsers cannot set an `Authorization` header on a WebSocket, and a token in the URL would end up in server and proxy logs.
- **Reconnects** use exponential backoff with jitter: 0.5 s, 1 s, 2 s and so on, up to 15 s, with each delay randomised. Without jitter, every client of a server that just restarted would reconnect at the same instant and could knock it over again (a "thundering herd").
- **Dead connections are detected from both ends.**
  - The server pings every 30 s and drops sockets that missed the previous ping.
  - JavaScript cannot send WebSocket ping frames, so the client sends a `ping` event every 25 s. With no `pong` within 10 s, it declares the connection dead.

  This catches "half-open" connections, where the socket looks open but nothing gets through: a laptop waking from sleep, or Wi-Fi with no internet. The client also drops the socket at once when the browser fires its `offline` event.

### 7.2 What happens on every (re)connect

`resync()` in [store.ts](../client/src/lib/store.ts) runs after each successful authentication:

1. **Flush the outbox.** Every message still pending is sent again with its original `clientMsgId` (safe because of [6.2](#62-no-duplicates-idempotent-sends)).
2. **Refresh the chat list**, to pick up new chats, unread counts and other members' receipt markers.
3. **Catch up** on every chat whose history is loaded: `GET /messages?after=<seq>`, page by page, then `GET /messages?changedAfter=<n>` for edits, deletes and reactions ([7.5](#75-changes-to-existing-messages)).
4. **Acknowledge delivery** (`message.delivered`) for anything newer than this device's delivered marker.
5. **Mark the open chat as read**, if the tab is visible.

### 7.3 Catch up from the last gap-free point

Catch-up must start from the highest seq the client holds **with no gaps below it**, not from the highest seq it holds. The browser tests found this race:

```
While Alice is offline, Bob sends a message            → seq 3
Alice reconnects and flushes her outbox first
Her pending message is acked                           → seq 4
Catch-up asks for "after 4"                            → seq 3 is skipped
```

`contiguousSeq()` in [messages.ts](../client/src/lib/messages.ts) walks the loaded messages from the oldest and stops at the first gap. The same check runs when a live `message.new` arrives: if there is a hole before it (a message lost on a socket that died unnoticed), the client fetches the hole immediately instead of waiting for the next reconnect. Only one catch-up runs per chat at a time.

### 7.4 Client state

| State | Held as | Notes |
|---|---|---|
| Messages | per conversation, sorted by `seq`, pending ones last | `mergeMessages()` deduplicates by id and replaces a pending bubble when its ack arrives |
| Ticks | **derived** from other members' markers | In groups, a message turns blue only when every other member has read it (lowest marker) |
| Unread count | **derived**: `lastSeq − my lastReadSeq` | Never stored. A stored counter incremented per message drifted when one message was counted twice; two numbers that only move forward cannot drift |
| Conversations | per id, merged with `mergeConversation()` | A snapshot fetched from the server replaces local data, except `lastSeq` and the delivered/read markers, which only move forward. A snapshot can be older than local state: it may have been built before our own read receipt reached the server, and taking it as-is brought back an unread badge on a chat that was open on screen |
| Typing | per conversation → user → expiry time | Never stored on the server. Sent at most every 2.5 s, shown for 3 s, cleared when that user's message arrives |

The pure functions in `messages.ts` hold the logic that is easy to get wrong, so they can be unit-tested without React or a network.

### 7.5 Changes to existing messages

Replies, reactions, edits and deletes for everyone. A reply is an ordinary new message with a `replyToId`, so it needs nothing new. The other three change messages that already exist, and that breaks the catch-up above: it fetches messages by `seq`, and an edited message keeps its old `seq`. A device that was offline during an edit would show the old text forever.

The fix is a second counter per conversation, `lastChangeSeq`, used the same way as `lastSeq`:

```
Bob reacts 👍 to message 12       → change 1, stamped on message 12
Alice edits message 9             → change 2, stamped on message 9
Alice deletes message 12          → change 3, stamped on message 12
Carol was offline, last saw change 0:
  GET /messages?changedAfter=0    → [message 9 (change 2), message 12 (change 3)]
```

Each message appears once, in its current state, so a reaction that was later deleted never reaches Carol.

- **Why not a new seq per change?** Message seqs must stay gap-free: `contiguousSeq()` and the unread count depend on it. Changes therefore get their own numbers.
- **Ordering.** Taking the next change number locks the conversation row, as sending does, so changes to one conversation are committed one at a time, in number order. A change that turns out to change nothing (the same text, the same emoji) rolls back and leaves no gap.
- **Race-safe checks.** "Not deleted yet" is checked again inside the transaction, in the `UPDATE`'s `WHERE` clause. Otherwise an edit from one tab could land on a message just deleted from another.
- **Old copies never win.** A page of history fetched before an edit can arrive after the edit event. `mergeMessages()` and `applyChanges()` keep whichever copy has the higher `changeSeq`.
- **Lost updates.** The client moves its change number forward only one step at a time. A `message.updated` that skips a number means one was lost on a dead socket, so the client catches up straight away, as it does for message gaps.
- **History stays private.** People added to a group don't see older messages ([9](#9-group-chats)). So changes to those messages are sent only to members who joined before them, and a reply quoting one shows "From before you joined" instead of its text. Those members never receive some change numbers, so the change catch-up returns `lastChangeSeq` as well, and the client sets its number to it after the last page.
- **Delete keeps the row.** A deleted message stays as a placeholder with its `seq`, so seqs stay gap-free and replies still point somewhere. Its text, file and reactions are removed. The file is removed from storage only after the delete is committed.
- **HTTP, not the WebSocket.** The person making the change waits for the result anyway, and HTTP gives them a status and an error message without extra protocol. Everyone else hears about it as `message.updated`. The client doesn't change the screen before the server answers: an edit can be refused (after 15 minutes, or if the message was deleted meanwhile), and taking back a change the user already saw is worse than a short wait.

## 8. Presence and last seen

A user is **online** while they have at least one open socket. When their last socket closes, the server records `User.lastSeenAt`, and the client shows "last seen today at 10:22".

```mermaid
sequenceDiagram
    participant A as Alice
    participant S as Server
    participant B as Bob (shares a chat with Alice)

    A->>S: connects (first socket)
    S-->>B: presence {online: true}
    Note over A: Alice refreshes the page
    A-xS: socket closes
    Note over S: grace period starts (5 s)
    A->>S: new socket within 5 s
    Note over S: grace period cancelled, nothing announced
    Note over A: Alice closes the app
    A-xS: last socket closes
    Note over S: 5 s pass with no new socket
    S->>S: lastSeenAt = now
    S-->>B: presence {online: false, lastSeenAt}
```

Design points ([presence.ts](../server/src/realtime/presence.ts)):

- **Transitions, not sockets.** Adding and removing a connection reports how many the user has left, across all server instances. Only the first and the last count: a second tab, or closing one of two tabs, announces nothing.
- **Grace period.** Going offline is announced only after 5 seconds without a new socket. Without it, every page refresh would flash "last seen just now" to all of a user's contacts.
- **Only contacts are told.** Presence goes only to people who share at least one conversation with the user, and `lastSeenAt` is only visible in the member lists of shared conversations.
- **Snapshot plus events.** Conversation summaries include each member's `online` and `lastSeenAt`, so a client that reconnects gets the current state from its chat list refresh, and live `presence` events keep it current after that.
- **Where connections are counted.** With one process, an in-memory map is exact. With several, no process sees every connection, so they are counted in Redis (see [10.2](#102-presence-across-instances)).

## 9. Group chats

### 9.1 Roles and rules

| Action | Who | Rule |
|---|---|---|
| Create | anyone | The creator becomes `ADMIN`. At least one other person, at most 100 members |
| Rename | admins | |
| Add members | admins | New members see messages from the moment they were added, not older history |
| Remove a member | admins | The removed person loses access to the whole conversation |
| Leave | any member | If the last admin leaves, the longest-standing member becomes admin. The group is deleted when its last member leaves |

Non-admin members get `403` for admin actions. Non-members get `404`, as everywhere else. Direct chats cannot be turned into groups.

### 9.2 Changes are messages

Every change is written in **one transaction** together with a `SYSTEM` message ([groups.ts](../server/src/services/groups.ts)):

```
BEGIN
  lastSeq += 1 → INSERT message {kind: SYSTEM, meta: {action: "added", userIds: [...]}}
  INSERT the new members, with joinedSeq = (that message's seq − 1)
COMMIT
```

This gives three properties:

- **One timeline.** Changes take a seq like any other message, so every member sees "Alice added Bob" at the same point between the same messages, and offline catch-up delivers changes with no extra mechanism.
- **The member list and the timeline cannot disagree**, because both are written or neither is.
- **New members start exactly at the "added" message.** `joinedSeq` is just below it, so the "added" message is the first thing they see. Their read markers start at the same point, so their unread count starts at 1 and the senders' read ticks are not held back by people who were never meant to read older messages.

System messages store `meta` (what happened, to whom), not finished text. Clients build the text, so it can say "You added Bob" and use people's current names. Someone who was removed or left is no longer in the member list, so `meta.names` keeps a snapshot of every name the message mentions.

### 9.3 Notifying members

After a change, the server sends members:

- `conversation.updated`, so they fetch the conversation again (title, members and roles)
- `message.new`, with the system message

A removed member gets `conversation.removed` instead, and their client drops the chat. If they were offline, the chat-list refresh on reconnect no longer includes it and the client drops it then. New groups reach other members as a `message.new` for a conversation the client does not know yet, which it then fetches. That is the same path as a stranger's first DM.

### 9.4 Seen by

Under your latest message in a group, "Seen by Bob, Cat" names who has read it, and "Message info" lists who has read it, who has received it and who hasn't yet. It needs no new data: it is worked out on the client from the markers every member already has ([4](#4-data-model)). Someone has read message *n* when their `lastReadSeq ≥ n`. The member list now includes `joinedSeq`, so people who joined after a message are left out: they never had it.

It shows **who**, not **when**. A time per person per message would need a receipt row for each recipient of each message, which is what the markers avoid: in a 100-person group, one message would be 99 rows and every "read" would update many of them. A marker's own timestamp can't stand in for it either, since it records when the marker last moved, not when it passed a particular message. Showing a wrong time would be worse than showing none.

## 10. Running several server instances

One process can hold tens of thousands of sockets, but a real deployment runs several: for more capacity, and so a restart or crash doesn't disconnect everyone. Behind a load balancer, Alice may be connected to instance 1 and Bob to instance 2, so instance 1 cannot hand Alice's message to Bob's socket itself.

### 10.1 Pub/Sub between instances

```mermaid
flowchart LR
    A[Alice] --> S1[Instance 1]
    B[Bob] --> S2[Instance 2]
    B2[Bob, 2nd tab] --> S1
    S1 -- "publish {userIds, event}" --> R[(Redis channel zuno:events)]
    R -- every instance is subscribed --> S1
    R --> S2
    S2 --> B
    S1 --> B2
```

Everything that sends to users goes through one call, `hub.sendToUsers(userIds, event, exceptConnId)` ([hub.ts](../server/src/realtime/hub.ts)). The hub publishes an envelope on a **bus**. Every instance receives every envelope and delivers it to whichever of those users' sockets it holds. `exceptConnId` skips the socket that sent the message, which may be on any instance.

There are two bus implementations behind one interface:

| | Bus | Presence store |
|---|---|---|
| One process (no `REDIS_URL`) | `LocalBus`: calls the local delivery directly | `LocalPresenceStore`: in-memory map |
| Several (`REDIS_URL` set) | `RedisBus`: Redis Pub/Sub, one publisher and one subscriber connection | `RedisPresenceStore`: sorted sets in Redis |

Nothing else in the server knows which one is running. The scaling tests start two hubs in one test process, connected through the real Redis, with users on different instances.

Redis Pub/Sub is fire-and-forget: an instance that is briefly disconnected from Redis misses events. That is acceptable here because Pub/Sub only carries *live* delivery. Messages are stored in Postgres first, and clients catch up from their last gap-free seq after any reconnect ([7.3](#73-catch-up-from-the-last-gap-free-point)), so a missed live event delays a message but never loses it. A durable queue (Redis Streams, Kafka) would be needed only if the bus itself had to guarantee delivery.

### 10.2 Presence across instances

Each user has a sorted set `zuno:presence:<userId>`. Members are connection ids, and scores are the time of that connection's last heartbeat. Adding and removing a connection are small Lua scripts (run with `EVAL`), so "add, then count" is atomic and two instances can't both decide they saw the user's first connection.

An instance that crashes can't remove its connections. The heartbeat (every 30 s) refreshes each connection's score, and counting ignores entries older than 90 s, so users of a crashed instance go offline within about a minute and a half instead of staying online forever. The scripts also delete those stale entries.

## 11. Photos and files

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    participant St as Object storage (S3)
    participant B as Bob

    C->>S: POST /api/uploads {conversationId, name, contentType, size}
    S->>S: member? type and size allowed?
    S-->>C: {key, url} (presigned PUT, valid 5 min)
    C->>St: PUT url (the file, with progress)
    C->>S: message.send {clientMsgId, body, attachment {key, ...}}
    S->>St: HEAD key: real size and type
    S->>S: store message (seq) as usual
    S-->>B: message.new {message with attachment}
    B->>S: GET /api/conversations/:id/messages/:messageId/attachment
    S-->>B: {url} (presigned GET, valid 1 h)
    B->>St: GET url
```

Design points ([services/uploads.ts](../server/src/services/uploads.ts)):

- **Bytes never pass through our server.** The server signs a URL and the browser uploads straight to storage. Our server stays small and fast whatever the file size, and the WebSocket only carries a short description of the file.
- **A presigned URL doesn't limit what is uploaded.** Someone can request a URL for a 1 KB PNG and upload 2 GB of HTML with it. So before storing a message, the server looks at the stored object. Its size and type must match what was declared and allowed, or the object is deleted and the message refused. Only the object can be trusted, not what the client says about it.
- **Keys are scoped.** Keys look like `conversations/<conversationId>/<userId>/<uuid>/<name>`, and a message may only refer to the sender's own uploads for that conversation. Nobody can attach someone else's file, or a file from another chat.
- **Downloads are checked like messages.** The download link comes from an endpoint that checks membership and `joinedSeq`, so people added to a group later can't fetch older files either. Links expire after an hour; the client caches them and asks again shortly before they run out. Fetching links from an endpoint is necessary because an `<img>` tag can't send an `Authorization` header.
- **Only images are shown inline.** JPEG, PNG, GIF and WebP up to 10 MB are displayed; anything else (up to 25 MB) is served with `Content-Disposition: attachment`. An uploaded HTML file must never be opened as a page on a domain the user trusts.
- **No layout jumps.** The client sends a photo's width and height with the message, so every device reserves the right space before the image loads.
- **Uploads fit the existing guarantees.** A file message is a pending message like any other, with the same `clientMsgId`. While the file uploads, the outbox does not send it. If the upload fails, the bubble offers a retry, which uploads again and then sends with the same `clientMsgId`, so a retry still can't create a duplicate.

**Voice notes** use the same path. The browser records with `MediaRecorder` (Opus in WebM in Chrome and Firefox, AAC in MP4 in Safari) and samples the loudness with a Web Audio `AnalyserNode` while recording ([voice.ts](../client/src/lib/voice.ts)). The note is uploaded like any file, and its attachment carries two more fields:

- `duration`, measured by the recording browser. Chrome writes WebM recordings without a duration in the file, so a player would show `Infinity` and couldn't draw progress.
- `waveform`, up to 64 loudness values from 0 to 31, so every device can draw the note before downloading it.

The server validates both and serves the common audio types inline, so they stream into an `<audio>` element; like images, they can't run code. Push notifications and the chat list show "🎤 Voice message (0:12)".

Locally, [SeaweedFS](https://github.com/seaweedfs/seaweedfs) provides the S3 API in Docker. In production any S3-compatible service works (AWS S3, Cloudflare R2, MinIO). The server uses Bun's built-in S3 client. It signs URLs with the public endpoint (`S3_PUBLIC_ENDPOINT`, what browsers can reach) and inspects objects through the internal one (`S3_ENDPOINT`), because in Docker these differ.

## 12. Push notifications

```mermaid
sequenceDiagram
    participant B as Bob's browser
    participant SW as Bob's service worker
    participant S as Server
    participant P as Push service (Google, Mozilla, Apple)

    B->>SW: register /sw.js
    B->>P: subscribe(VAPID public key)
    P-->>B: subscription {endpoint, keys}
    B->>S: POST /api/push/subscriptions
    Note over B: Bob closes the tab
    S->>S: message for Bob; Bob has no connection on any instance
    S->>P: POST endpoint (payload encrypted for Bob's browser, signed with VAPID)
    P->>SW: push event
    SW->>SW: showNotification("Alice", "are you there?")
    Note over SW: Bob clicks it
    SW->>B: open /?chat=<id> (or focus an open tab and switch chat)
```

- **Muted chats are silent.** Members whose `mutedUntil` is in the future are left out before anything else is checked.
- **Only people with no connection are notified.** After a message is stored and delivered, the server asks the presence store which members have no open connection on any instance, and pushes only to them. The grace period doesn't apply here: someone who closed the tab a second ago should be notified.
- **The push service can't read messages.** Web Push encrypts the payload for the browser's keys, and VAPID signs the request so the push service knows it comes from us. The payload carries the title, a preview of at most 120 characters and the chat id.
- **One notification per chat.** Notifications use the chat id as their `tag`, so a newer message replaces the older notification instead of stacking.
- **Never in the way of messaging.** Pushes are sent after the message is acked and delivered, without waiting, and errors are logged, never thrown.
- **Dead subscriptions are removed.** When the push service answers 404 or 410, the browser has unsubscribed or the subscription expired, and the row is deleted.
- **A browser belongs to one person.** Subscribing upserts by endpoint, so if Cat signs in on a browser Bob used, Bob's notifications stop there. Signing out deletes the subscription and unsubscribes the browser.
- **Turned on with a click.** Browsers only show the permission prompt in response to a user action, so notifications are enabled from the menu, never on page load.

VAPID keys come from `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (`bunx web-push generate-vapid-keys`). Without them, push is off and the menu says so.

## 13. Security

| Concern | How it is handled |
|---|---|
| Passwords | Hashed with `Bun.password` (argon2id). Login gives the same error for an unknown email and a wrong password, so it does not reveal which accounts exist |
| Sessions | JWT signed with HS256, expiring after 7 days, sent as `Authorization: Bearer`. The secret comes from `JWT_SECRET` |
| Authorization | `assertMember()` runs on **every** route and WebSocket event that touches a conversation. Non-members get "not found" rather than "forbidden", so ids cannot be probed for existence |
| Input validation | zod validates every REST body and query, and every WebSocket frame, before it reaches the services |
| Abuse | WebSocket token bucket (10 events/s, burst 20), 16 KB frame limit, 100 KB JSON body limit, 4000-character messages, 5 s to authenticate |
| Files | Uploads are scoped to the sender and conversation, checked against the stored object before use, and downloaded through short-lived signed links after a membership check. Only images are shown inline; everything else downloads as an attachment |
| Push | Payloads are encrypted for the receiving browser. Subscriptions are deleted on sign-out and moved, not shared, when someone else subscribes on the same browser |
| Token storage (client) | `localStorage`, so a refresh keeps you signed in. Trade-off: any script on the page can read it, so an XSS bug would leak it. An httpOnly cookie avoids that but needs CSRF protection. React's escaping of rendered text is the main XSS defence today |

## 14. Limits

| Limit | Value | Where |
|---|---|---|
| Message length | 4000 characters | `realtime/protocol.ts` |
| WebSocket frame | 16 KB | `realtime/server.ts` |
| WebSocket events | 10/s per connection, bursts of 20 | `realtime/server.ts` |
| Time to authenticate a socket | 5 s | `realtime/server.ts` |
| Server heartbeat | every 30 s | `realtime/server.ts` |
| Client heartbeat | ping every 25 s, dead after 10 s without pong | `lib/socket.ts` |
| Reconnect backoff | 0.5 s doubling to 15 s, with jitter | `lib/socket.ts` |
| History page | 50 messages (catch-up pages of 100) | `lib/store.ts` |
| Password | 8–128 characters | `routes/auth.ts` |
| Token lifetime | 7 days | `auth.ts` |
| Group size | 100 members | `services/groups.ts` |
| Pinned chats | 3 per person | `services/conversations.ts` |
| Offline grace period | 5 s before "last seen" is announced | `realtime/presence.ts` |
| Presence entry without heartbeat | ignored after 90 s | `realtime/redis.ts` |
| Photo (JPEG, PNG, GIF, WebP) | 10 MB | `services/uploads.ts` |
| Other files | 25 MB | `services/uploads.ts` |
| Upload URL / download link | valid 5 min / 1 h | `storage.ts` |
| Push preview | 120 characters; kept by the push service for 24 h | `services/push.ts`, `push.ts` |

## 15. Testing

| Layer | What runs | Covers |
|---|---|---|
| Server end-to-end (`server/tests`, 49 tests) | A real HTTP server, real WebSocket clients, and the docker-compose Postgres, Redis and S3 | Send/ack/deliver, retry deduplication, ordering of rapid sends, receipts and unread counts, outsiders blocked on REST and WebSocket, pagination, ping/pong, concurrent DM creation; groups (roles, history hidden from new members, removal, admin handover, rename); presence (grace period, multiple tabs, privacy); two instances through Redis (delivery, receipts, typing, presence, crashed instances); uploads (size and type tampering, foreign keys, late joiners); push (who is notified, dead subscriptions, shared browsers, failures) |
| Client unit (`client/src/lib/*.test.ts`, 18 tests) | Pure functions | Merging and deduplication, ack replacing pending, gap detection, ticks in DMs and groups, unread counts, system message and attachment text, forward-only conversation merging |
| Browser (`e2e/`, Playwright, 4 tests) | Two and three real Chrome sessions against the real stack | Typing, all three ticks, offline sending, outbox flush, catch-up, no duplicate bubbles, session kept across refresh, phone layout; groups through the UI; online and last seen; photos and files end to end; push notifications through Chrome's real push service (opt-in, needs internet) |

The scaling tests include a negative control: the same two hubs *without* Redis do not deliver to each other, which shows the tests really exercise the bus. The push tests replace the sender with a fake, since there is no push service in CI; the browser test covers the real one.

Every concurrency bug described in this document was found by one of these tests, not by reading code. That is the main argument for testing against a real database and real sockets instead of mocks.

## 16. Design decisions

| Decision | Alternatives | Why this one |
|---|---|---|
| Raw WebSockets (`ws`) | Socket.IO, SSE, long polling | Two-way, low overhead, and keeps reconnects, acks and heartbeats visible in our own code instead of hidden in a library |
| Server-assigned per-conversation `seq` | Client timestamps, global id order | Total order per chat that is easy to paginate and to check for gaps |
| Client-generated `clientMsgId` | Server-side dedupe on content and time | The only reliable way to tell a retry from a new message with the same text |
| Per-member read and delivered markers | A status row per message per recipient | O(1) writes to mark a whole chat read; ticks and unread counts follow from two integers |
| Messages stored once per conversation (fan-out on read) | A copy in each member's inbox (fan-out on write) | Simpler and cheaper for small chats and groups; fan-out on write pays off mainly for very large audiences |
| REST for history, WebSocket for live events | Everything over WebSocket | History is paginated request/response data; REST gives caching, status codes and simple retries |
| Derived unread counts and ticks | Stored counters | Cannot drift out of sync |
| Group changes as SYSTEM messages in the seq timeline | A separate audit or events table | Changes arrive in order with the messages around them, and catch-up needs no second mechanism |
| `joinedSeq` per member | Show new members the full history | Matches what people expect from a group: joining doesn't reveal earlier conversation |
| Presence with a 5 s grace period, counted in memory or in Redis | One TTL key per user | A sorted set per user counts each connection separately, so one tab closing can't mark someone offline who still has another tab open; stale entries expire individually |
| Redis Pub/Sub between instances | Sticky sessions only, Redis Streams, Kafka | Every instance must reach every user, so stickiness alone isn't enough. Live delivery can tolerate a lost event because Postgres plus catch-up guarantee delivery |
| Presigned uploads straight to storage | Uploading through the server or the WebSocket | The server never handles file bytes; storage does what it's built for |
| Check the stored object when the message is sent | Trust the client's description | A presigned URL doesn't enforce size or type |
| Web Push with VAPID | Polling, a native app, third-party notification services | Standard in all major browsers, works with the tab closed, and the payload is encrypted end to end to the browser |
| A separate change counter for edits, deletes and reactions | A new seq per change; refetching whole chats on reconnect | Keeps message seqs gap-free, and catch-up stays one indexed query |
| Zustand plus pure helper functions | Redux, TanStack Query, React context | Small, with the real-time logic visible in one place; the helpers are unit-testable |

## 17. Known limitations and roadmap

Known gaps:

- The outbox lives in memory: pending messages are lost if the tab is closed while offline. Persisting it in IndexedDB would fix this.
- Delivery is acknowledged for a chat's latest seq when the chat list is refreshed, even if that chat's messages have not been downloaded yet.
- There is no token refresh or revocation: tokens are valid for 7 days, and signing out only forgets the token on that device.
- Client and server types are kept in step by hand.
- Removed members lose access to the group's whole history, not just to new messages.
- Presence is not shown for groups, only in direct chats and in group member lists.
- A file is uploaded before its message is sent. If the message is never sent (the tab closes, or the server refuses it), the object stays in storage. A storage lifecycle rule, or a cleanup job for keys no message refers to, would remove them.
- Files are deleted with neither their message nor their conversation, and photos are not resized: every device downloads the original. Thumbnails generated after upload would save data on phones.
- Push notifications are skipped while any of a user's devices is connected, so a phone doesn't get a notification while the laptop is open.

Planned next: **end-to-end encryption** with the Signal protocol through `libsignal`, never hand-written crypto. It changes most of the design: the server would store only ciphertext, so it could no longer check what is sent, build notification previews or search messages, and every device would need its own keys. It is a separate project rather than a feature.

Done: message search ([4](#4-data-model)), voice notes ([11](#11-photos-and-files)), "seen by" ([9.4](#94-seen-by)), replies, reactions, edits and deletes ([7.5](#75-changes-to-existing-messages)), presence and last seen ([8](#8-presence-and-last-seen)), group chats ([9](#9-group-chats)), several server instances ([10](#10-running-several-server-instances)), photos and files ([11](#11-photos-and-files)), push notifications ([12](#12-push-notifications)).
