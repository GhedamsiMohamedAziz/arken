import { Router, Response } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { validateBody } from "../middleware/error";
import { classifyEvents } from "./classify";

export const gatherRouter = Router();
gatherRouter.use(requireAuth);

const ClassifySchema = z.object({
  events: z
    .array(
      z.object({
        id: z.string().min(1),
        text: z.string().max(4000),
        source: z.string().max(200).optional(),
        kind: z.string().max(80).optional(),
      })
    )
    .max(500),
});

// Enrich a batch of intake events with a semantic class + priority (D1).
gatherRouter.post(
  "/classify",
  validateBody(ClassifySchema),
  async (req: AuthedRequest, res: Response) => {
    res.json({ classifications: classifyEvents(req.body.events) });
  }
);
