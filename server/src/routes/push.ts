import { Router } from "express";
import { z } from "zod";
import { HttpError } from "../errors";
import { requireAuth } from "../middleware/requireAuth";
import { pushEnabled, vapidPublicKey } from "../push";
import { removeSubscription, saveSubscription, subscriptionSchema } from "../services/push";

const router = Router();

// The browser needs our public key to subscribe. Not secret, but there is
// nothing to subscribe to when the server has no keys.
router.get("/public-key", (_req, res) => {
  if (!pushEnabled) throw new HttpError(503, "Push notifications are not configured on this server", "unavailable");
  res.json({ publicKey: vapidPublicKey });
});

router.use(requireAuth);

router.post("/subscriptions", async (req, res) => {
  await saveSubscription(res.locals.userId, subscriptionSchema.parse(req.body));
  res.status(204).end();
});

// Called on logout and when the user turns notifications off.
router.delete("/subscriptions", async (req, res) => {
  const { endpoint } = z.object({ endpoint: z.string().min(1) }).parse(req.body);
  await removeSubscription(res.locals.userId, endpoint);
  res.status(204).end();
});

export default router;
