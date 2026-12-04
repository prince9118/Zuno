import { createServer } from "node:http";
import { createApp } from "./app";
import { createHub } from "./realtime/hub";
import { attachRealtime } from "./realtime/server";

const redisUrl = process.env.REDIS_URL || undefined;
const hub = await createHub({ redisUrl });

const server = createServer(createApp(hub));
attachRealtime(server, hub);

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => {
  const mode = redisUrl ? "Redis: can run several instances" : "in-memory: single instance";
  console.log(`Server listening on port ${port} (WebSocket at /ws, ${mode})`);
});

// Docker sends SIGTERM on stop: close sockets and Redis connections cleanly.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.closeAllConnections();
    server.close();
    hub.close().finally(() => process.exit(0));
  });
}
