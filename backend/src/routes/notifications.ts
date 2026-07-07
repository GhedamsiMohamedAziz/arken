import { Router, Response } from "express";
import { AuthedRequest, requireAuth } from "../middleware/auth";
import { listNotifications, markAllRead } from "../services/notification.service";

export const notificationsRouter = Router();

notificationsRouter.use(requireAuth);

notificationsRouter.get("/", async (req: AuthedRequest, res: Response) => {
  const result = await listNotifications(req.auth!.userId, req.auth!.tenantId);
  res.json(result);
});

notificationsRouter.post("/read", async (req: AuthedRequest, res: Response) => {
  await markAllRead(req.auth!.userId, req.auth!.tenantId);
  res.json({ message: "All notifications marked as read." });
});
