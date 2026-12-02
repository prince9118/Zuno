import { createServer } from "node:http";
import { app } from "./app";
import { attachRealtime } from "./realtime/server";

const server = createServer(app);
attachRealtime(server);

const port = Number(process.env.PORT) || 3000;
server.listen(port, () => console.log(`Server listening on port ${port} (WebSocket at /ws)`));
