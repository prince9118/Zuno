# Zuno

A real-time messenger with direct and group chats. Messages arrive instantly, show delivered and read ticks, keep their order, and are never lost or duplicated when the connection drops.

## Features

- One-to-one and group chats with live delivery over WebSockets
- ✓ sent, ✓✓ delivered and blue ✓✓ read ticks (in groups, blue once everyone has read)
- Online status and "last seen"
- Groups with admins: create, rename, add and remove members, leave
- New group members see messages from when they joined, not earlier history
- Photos and files: upload progress, retry, inline photos, downloads
- Push notifications when the app is closed, opening the right chat on click
- Runs as several server instances behind a load balancer (Redis)
- Replies with quotes, emoji reactions, editing for 15 minutes and deleting for everyone
- Search across all your chats, jumping to the message even if it is far back in the history
- Voice notes with a waveform, seeking and playback speed
- "Seen by" in groups, and message info showing who has read and received each message
- Typing indicators and unread badges
- Writing while offline: messages wait in an outbox and send on reconnect
- Automatic catch-up on missed messages after reconnecting
- Detection of dead connections, with reconnects using backoff
- Search for people by name or email
- Pin up to 3 chats to the top, mute a chat for 8 hours, a week or always (no notifications, a grey unread count), and archive chats into their own folder; these settings are yours alone
- Responsive layout for phones and desktop: floating panels, a glass header, a single-pill composer, chat filters (All / Unread / Groups) and a jump-to-latest button that counts new messages
- Light, dark or system theme, saved per browser and applied before the first paint, with reduced-motion support
- Delivery ticks that draw themselves as a message is sent, delivered and read

## How it works

- **Ordering:** the server gives every message a sequence number within its conversation. Clients sort by it and never trust device clocks.
- **No duplicates:** the client creates an id for each message before sending. A retry after a dropped connection reuses it, so the server stores and delivers the message once.
- **Offline:** pending messages are resent on reconnect. The client then fetches what it missed, starting from the last point where it has no gaps.
- **Ticks and unread counts:** each member has a delivered marker and a read marker that only move forward. Ticks and unread counts are calculated from them, never stored.
- **Dead connections:** the server and client both send heartbeats, so a connection that dies silently (a sleeping laptop, Wi-Fi with no internet) is noticed within seconds.
- **Group changes are messages:** "Alice added Bob" is written in the same transaction as the change and takes its place in the message order, so every member sees changes at the same point, including after being offline.
- **Presence:** online means at least one open connection. Going offline is announced only after a 5-second grace period, so refreshing the page doesn't flash "last seen just now".
- **Several instances:** every event goes through Redis Pub/Sub, and each instance delivers it to the sockets it holds. Connections are counted in Redis, so presence is right whichever instance someone is connected to.
- **Files:** the browser uploads straight to S3-compatible storage with a presigned URL; file bytes never pass through the server. Before a message refers to a file, the server checks the stored object's real size and type.
- **Edits, deletes and reactions:** each change takes a number from a second per-conversation counter, so a device that was offline asks for "everything that changed after N", just as it asks for new messages.
- **Search:** a Postgres trigram index makes "contains" searches fast, with the same access rules as reading a chat.
- **Push:** people with no open connection get a Web Push notification, encrypted for their browser.

The full design, with diagrams, is in **[docs/architecture.md](docs/architecture.md)**. The WebSocket and REST reference is in [docs/realtime-protocol.md](docs/realtime-protocol.md).

## Stack

| Part | Tech |
|---|---|
| Server | Bun, Express 5, `ws` WebSockets, Prisma 7, PostgreSQL 16, Redis 7, zod, JWT (`jose`), `web-push` |
| Storage | Any S3-compatible service (SeaweedFS locally) |
| Client | React 19, Vite, TypeScript, Zustand, a service worker for notifications |
| Tests | `bun test` (server and client), Playwright with real Chrome (browser) |
| Local infrastructure | Docker Compose |

## Project structure

```
server/   REST API + WebSocket server, Prisma schema and migrations, end-to-end tests
client/   React web app and service worker
e2e/      Playwright browser tests
docs/     architecture and protocol documentation
```

## Running locally

Requirements: [Bun](https://bun.sh) and Docker.

**Quick start** (the server runs in Docker; only the web client runs on your machine):

```bash
cd server && cp .env.example .env    # set JWT_SECRET first
docker compose up -d --build         # Postgres, Redis, S3 and the API on :4000 (migrations run on start)
curl http://localhost:4000/health    # {"status":"ok"}
cd ../client && bun install && bun run dev   # open http://localhost:5173
```

**Development setup** (the server runs on your machine and reloads on changes):

```bash
# 1. Infrastructure and server setup
cd server
cp .env.example .env          # then set JWT_SECRET to a long random string
bunx web-push generate-vapid-keys   # optional: paste the keys into .env to enable notifications
docker compose up -d db redis s3 s3-init   # Postgres :5433, Redis :6380, S3 :9000
bun install
bunx prisma migrate dev       # creates tables and generates the Prisma client

# 2. API + WebSocket server on http://localhost:4000
bun run dev

# 3. Web client on http://localhost:5173 (in another terminal)
cd client
bun install
bun run dev
```

Open http://localhost:5173 in two different browsers (or a normal and a private window), register two accounts, and start a chat or a group with the **+** button.

Ports 5433 (database), 6380 (Redis), 9000 (S3) and 4000 (API) can be changed with `DB_PORT`, `REDIS_PORT`, `S3_PORT` and `API_PORT` for Docker Compose, and `PORT` in `server/.env`.

Each feature switches off cleanly when its service isn't configured: without `REDIS_URL` the server runs as a single instance, without the `S3_*` settings uploads answer 503, and without VAPID keys the notifications menu says they aren't set up.

To try several instances, start a second server with `PORT=4001 bun run dev`; both share Redis, so users connected to different instances still chat live. `docker compose up -d` starts everything, including the server in a container. The container runs the code it was built from, so after pulling or changing server code, rebuild it with `docker compose up -d --build server` (it applies new migrations on start). A client newer than the server shows symptoms such as everyone appearing offline.

## Scripts

| Where | Command | Does |
|---|---|---|
| `server/` | `bun run dev` | Start the server, restarting on changes |
| `server/` | `bun test` | End-to-end tests (needs the database running) |
| `server/` | `bun run typecheck` | Type-check |
| `server/` | `bun run db:migrate` | Create and apply a migration after changing the schema |
| `client/` | `bun run dev` | Start the web app |
| `client/` | `bun test` | Unit tests |
| `client/` | `bun run build` | Type-check and build for production |
| `e2e/` | `bun install`, then `npx playwright test` | Browser tests in Chrome (starts its own server on :4100 and client on :5174) |
| `e2e/` | `E2E_PUSH=1 npx playwright test push` | Also test push through Chrome's real push service (needs internet and VAPID keys) |

## Tests

- **Server** (72 tests): end-to-end tests against a real HTTP server, real WebSocket clients, Postgres, Redis and S3. They cover delivery, retry deduplication, ordering, receipts, access control, pagination, groups, replies, reactions, edits and deletes, search, voice notes, pin, mute and archive, presence, two instances talking through Redis, upload tampering, and push notifications.
- **Client** (31 tests): unit tests for message merging, applying edits, "seen by", search snippets, waveforms, gap detection, ticks, unread counts, pinned-first sorting, muting, system message and attachment text, and merging server snapshots.
- **Browser** (7 tests): Playwright drives two or three real Chrome sessions through chatting, going offline and back, replies, reactions, edits and deletes, search, recording and playing voice notes with a fake microphone, "seen by", pinning, muting and archiving, groups, presence, photos and files, and push notifications.


