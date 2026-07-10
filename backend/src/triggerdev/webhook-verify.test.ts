import { describe, it, expect } from "vitest";
import { createHmac } from "crypto";
import { HookProvider } from "@prisma/client";
import {
  verifyWebhookSignature,
  summarizeWebhookEvent,
  slackUrlChallenge,
} from "./webhook-verify";

const SECRET = "s3cr3t-shared-key";
const hex = (data: string) => createHmac("sha256", SECRET).update(data).digest("hex");

describe("verifyWebhookSignature", () => {
  it("passes through when no secret is configured", () => {
    expect(verifyWebhookSignature(HookProvider.GENERIC, null, Buffer.from("{}"), {}).ok).toBe(true);
  });

  describe("GitHub", () => {
    const body = Buffer.from(JSON.stringify({ action: "labeled" }));
    it("accepts a valid X-Hub-Signature-256", () => {
      const headers = { "x-hub-signature-256": `sha256=${hex(body.toString())}` };
      expect(verifyWebhookSignature(HookProvider.GITHUB, SECRET, body, headers).ok).toBe(true);
    });
    it("rejects a tampered body", () => {
      const headers = { "x-hub-signature-256": `sha256=${hex(body.toString())}` };
      const tampered = Buffer.from(JSON.stringify({ action: "closed" }));
      expect(verifyWebhookSignature(HookProvider.GITHUB, SECRET, tampered, headers).ok).toBe(false);
    });
    it("rejects a missing signature header", () => {
      expect(verifyWebhookSignature(HookProvider.GITHUB, SECRET, body, {}).ok).toBe(false);
    });
    it("rejects a signature computed with the wrong secret", () => {
      const wrong = createHmac("sha256", "nope").update(body).digest("hex");
      const headers = { "x-hub-signature-256": `sha256=${wrong}` };
      expect(verifyWebhookSignature(HookProvider.GITHUB, SECRET, body, headers).ok).toBe(false);
    });
  });

  describe("Slack", () => {
    const body = Buffer.from(JSON.stringify({ type: "event_callback" }));
    const now = 1_700_000_000_000; // fixed clock (ms)
    const ts = String(Math.floor(now / 1000));
    const sign = (t: string) => `v0=${hex(`v0:${t}:${body.toString()}`)}`;

    it("accepts a fresh, correctly signed request", () => {
      const headers = { "x-slack-signature": sign(ts), "x-slack-request-timestamp": ts };
      expect(verifyWebhookSignature(HookProvider.SLACK, SECRET, body, headers, now).ok).toBe(true);
    });
    it("rejects a stale timestamp (replay)", () => {
      const oldTs = String(Math.floor(now / 1000) - 3600);
      const headers = { "x-slack-signature": sign(oldTs), "x-slack-request-timestamp": oldTs };
      expect(verifyWebhookSignature(HookProvider.SLACK, SECRET, body, headers, now).ok).toBe(false);
    });
    it("rejects a bad signature", () => {
      const headers = { "x-slack-signature": "v0=deadbeef", "x-slack-request-timestamp": ts };
      expect(verifyWebhookSignature(HookProvider.SLACK, SECRET, body, headers, now).ok).toBe(false);
    });
  });

  describe("generic", () => {
    const body = Buffer.from(JSON.stringify({ hello: "world" }));
    it("accepts X-Hook-Signature with or without the sha256= prefix", () => {
      const bare = hex(body.toString());
      expect(
        verifyWebhookSignature(HookProvider.GENERIC, SECRET, body, { "x-hook-signature": bare }).ok,
      ).toBe(true);
      expect(
        verifyWebhookSignature(HookProvider.GENERIC, SECRET, body, {
          "x-hook-signature": `sha256=${bare}`,
        }).ok,
      ).toBe(true);
    });
    it("rejects a missing header when a secret is set", () => {
      expect(verifyWebhookSignature(HookProvider.GENERIC, SECRET, body, {}).ok).toBe(false);
    });
  });
});

describe("slackUrlChallenge", () => {
  it("echoes the challenge for a Slack url_verification body", () => {
    expect(slackUrlChallenge(HookProvider.SLACK, { type: "url_verification", challenge: "abc" })).toBe("abc");
  });
  it("returns null for non-Slack providers", () => {
    expect(slackUrlChallenge(HookProvider.GITHUB, { type: "url_verification", challenge: "abc" })).toBeNull();
  });
  it("returns null for a normal Slack event", () => {
    expect(slackUrlChallenge(HookProvider.SLACK, { type: "event_callback" })).toBeNull();
  });
});

describe("summarizeWebhookEvent", () => {
  it("distills a GitHub issue event to the fields an agent needs", () => {
    const body = {
      action: "labeled",
      issue: {
        number: 42,
        title: "Login is broken",
        html_url: "https://github.com/acme/app/issues/42",
        body: "Steps to reproduce…",
        labels: [{ name: "bug" }, { name: "arken" }],
      },
      repository: { full_name: "acme/app" },
      sender: { login: "karim" },
    };
    const { eventLabel, summary } = summarizeWebhookEvent(HookProvider.GITHUB, { "x-github-event": "issues" }, body);
    expect(eventLabel).toBe("issues.labeled");
    expect(summary).toMatchObject({
      event: "issues",
      action: "labeled",
      number: 42,
      title: "Login is broken",
      url: "https://github.com/acme/app/issues/42",
      repository: "acme/app",
      sender: "karim",
      labels: ["bug", "arken"],
    });
  });

  it("distills a Slack event_callback to its message fields", () => {
    const body = { type: "event_callback", event: { type: "app_mention", text: "hi", user: "U1", channel: "C1", ts: "1.2" } };
    const { eventLabel, summary } = summarizeWebhookEvent(HookProvider.SLACK, {}, body);
    expect(eventLabel).toBe("app_mention");
    expect(summary).toMatchObject({ type: "app_mention", text: "hi", user: "U1", channel: "C1" });
  });

  it("passes an unknown provider's body through unchanged", () => {
    const body = { anything: 1 };
    const { eventLabel, summary } = summarizeWebhookEvent(HookProvider.GENERIC, {}, body);
    expect(eventLabel).toBeNull();
    expect(summary).toBe(body);
  });
});
