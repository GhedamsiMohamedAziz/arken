import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
import { config } from "../config";
import { HttpError } from "../middleware/error";

/**
 * AES-256-GCM helpers for OAuth tokens at rest.
 * Ciphertext format: base64(iv[12] | authTag[16] | ciphertext).
 */

function key(): Buffer {
  const hex = config.MCP_TOKEN_ENC_KEY;
  if (!hex || Buffer.from(hex, "hex").length !== 32) {
    throw new HttpError(
      500,
      "CONFIG_ERROR",
      "MCP_TOKEN_ENC_KEY must be set to 32 bytes of hex (64 chars). Generate one with: openssl rand -hex 32"
    );
  }
  return Buffer.from(hex, "hex");
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

export function decryptSecret(ciphertext: string): string {
  const raw = Buffer.from(ciphertext, "base64");
  const iv = raw.subarray(0, 12);
  const authTag = raw.subarray(12, 28);
  const data = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
