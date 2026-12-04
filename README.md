# Zuno

A real-time messenger with direct and group chats. Messages arrive instantly, show delivered and read ticks, keep their order, and are never lost or duplicated when the connection drops.

## Features

- One-to-one and group chats with live delivery over WebSockets
- ✓ sent, ✓✓ delivered and blue ✓✓ read ticks (in groups, blue once everyone has read)
- Online status and "last seen"
- Groups with admins: create, rename, add and remove members, leave
- New group members see messages from when they joined, not earlier history
- Typing indicators and unread badges
- Writing while offline: messages wait in an outbox and send on reconnect
- Automatic catch-up on missed messages after reconnecting
- Detection of dead connections, with reconnects using backoff
- Search for people by name or email
- Responsive layout for phones and desktop, with dark mode

## How it works

- **Ordering:** the server gives every message a sequence number within its conversation. Clients sort by it and never trust device clocks.
- **No duplicates:** the client creates an id for each message before sending. A retry after a dropped connection reuses it, so the server stores and delivers the message once.
- **Offline:** pending messages are resent on reconnect. The client then fetches what it missed, starting from the last point where it has no gaps.
- **Ticks and unread counts:** each member has a delivered marker and a read marker that only move forward. Ticks and unread counts are calculated from them, never stored.
- **Dead connections:** the server and client both send heartbeats, so a connection that dies silently (a sleeping laptop, Wi-Fi with no internet) is noticed within seconds.
- **Group changes are messages:** "Alice added Bob" is written in the same transaction as the change and takes its place in the message order, so every member sees changes at the same point, including after being offline.
- **Presence:** online means at least one open connection. Going offline is announced only after a 5-second grace period, so refreshing the page doesn't flash "last seen just now".

The full design, with diagrams, is in **[docs/architecture.md](docs/architecture.md)**. The WebSocket and REST reference is in [docs/realtime-protocol.md](docs/realtime-protocol.md).

## Stack

| Part | Tech |
|---|---|
| Server | Bun, Express 5, `ws` WebSockets, Prisma 7, PostgreSQL 16, zod, JWT (`jose`) |
| Client | React 19, Vite, TypeScript, Zustand |
| Local infrastructure | Docker Compose |

## Project structure

```
server/   REST API + WebSocket server, Prisma schema and migrations, end-to-end tests
client/   React web app
docs/     architecture and protocol documentation
```

## Running locally

Requirements: [Bun](https://bun.sh) and Docker.

```bash
# 1. Database and server setup
cd server
cp .env.example .env          # then set JWT_SECRET to a long random string
docker compose up -d db       # Postgres on localhost:5433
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

Ports 5433 (database) and 4000 (API) can be changed with `DB_PORT` and `API_PORT` for Docker Compose, and `PORT` in `server/.env`.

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

## Tests

- **Server** (27 tests): end-to-end tests against a real HTTP server, real WebSocket clients and Postgres. They cover delivery, retry deduplication, ordering, receipts, access control, pagination, group management and presence.
- **Client** (17 tests): unit tests for message merging, gap detection, ticks, unread counts, system message text and merging server snapshots.

## Roadmap

- [x] Accounts and sign-in
- [x] One-to-one real-time chat with ticks, typing and offline support
- [x] Presence and "last seen"
- [x] Group chats
- [ ] Images and files
- [ ] Push notifications
- [ ] Running several server instances (Redis Pub/Sub)
- [ ] End-to-end encryption
