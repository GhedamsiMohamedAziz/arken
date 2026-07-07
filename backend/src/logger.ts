import pino from "pino";
import { config } from "./config";

export const logger = pino({
  level: config.LOG_LEVEL,
  redact: {
    paths: [
      "req.headers.authorization",
      "*.authorization",
      "*.token",
      "*.password",
      "*.apiKey",
    ],
    censor: "[REDACTED]",
  },
  transport: config.isDev
    ? { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss" } }
    : undefined,
});
