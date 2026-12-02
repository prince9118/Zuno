import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { requireAuth } from "../middleware/requireAuth";

const router = Router();
router.use(requireAuth);

const searchSchema = z.object({ q: z.string().trim().min(2).max(100) });

// Find people to chat with, by email or name.
router.get("/search", async (req, res) => {
  const { q } = searchSchema.parse(req.query);
  const users = await prisma.user.findMany({
    where: {
      id: { not: res.locals.userId },
      OR: [
        { email: { contains: q, mode: "insensitive" } },
        { name: { contains: q, mode: "insensitive" } },
      ],
    },
    select: { id: true, email: true, name: true },
    take: 20,
  });
  res.json({ users });
});

export default router;
