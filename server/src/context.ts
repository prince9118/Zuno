import type { Request } from "express";
import type { Hub } from "./realtime/hub";

/** The Hub this request should use to reach connected users (set by createApp). */
export const hubOf = (req: Request) => req.app.locals.hub as Hub;
