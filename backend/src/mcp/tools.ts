import { MCPServer, MCPServerType } from "@prisma/client";
import { HttpError } from "../middleware/error";
import { safeFetch } from "../lib/safe-fetch";

/**
 * Host-side tool executors for remote MCP servers. The OAuth access token is
 * injected here and ONLY here — it never reaches containers, logs or events.
 */

export interface ToolResult {
  result: unknown;
  resultBytes: number;
}

const GITHUB_API = "https://api.github.com";

type Args = Record<string, unknown>;

function str(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new HttpError(422, "VALIDATION_ERROR", `Tool argument "${key}" must be a non-empty string.`);
  }
  return value;
}

async function githubRequest(
  token: string,
  method: string,
  path: string,
  body?: unknown
): Promise<unknown> {
  const res = await fetch(`${GITHUB_API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      (data as { message?: string } | null)?.message ?? `GitHub API returned ${res.status}`;
    throw new HttpError(502, "TOOL_ERROR", `github: ${message}`);
  }
  return data;
}

async function executeGitHubTool(token: string, tool: string, args: Args): Promise<unknown> {
  switch (tool) {
    case "list_repos": {
      const repos = (await githubRequest(
        token,
        "GET",
        "/user/repos?per_page=30&sort=updated"
      )) as Array<Record<string, unknown>>;
      return repos.map((r) => ({
        fullName: r.full_name,
        private: r.private,
        description: r.description,
        defaultBranch: r.default_branch,
        updatedAt: r.updated_at,
      }));
    }
    case "get_repo":
      return githubRequest(token, "GET", `/repos/${str(args, "owner")}/${str(args, "repo")}`);
    case "create_repo": {
      const repo = (await githubRequest(token, "POST", "/user/repos", {
        name: str(args, "name"),
        description: typeof args.description === "string" ? args.description : "",
        // Default to a private repo initialized with a README so it's usable
        // immediately (empty repos can't be cloned or committed to).
        private: args.private !== false,
        auto_init: args.auto_init !== false,
      })) as Record<string, unknown>;
      return {
        fullName: repo.full_name,
        htmlUrl: repo.html_url,
        cloneUrl: repo.clone_url,
        private: repo.private,
        defaultBranch: repo.default_branch,
      };
    }
    case "list_issues":
      return githubRequest(
        token,
        "GET",
        `/repos/${str(args, "owner")}/${str(args, "repo")}/issues?per_page=30&state=open`
      );
    case "create_issue":
      return githubRequest(
        token,
        "POST",
        `/repos/${str(args, "owner")}/${str(args, "repo")}/issues`,
        {
          title: str(args, "title"),
          body: typeof args.body === "string" ? args.body : "",
        }
      );
    case "get_file": {
      const ref = typeof args.ref === "string" ? `?ref=${encodeURIComponent(args.ref)}` : "";
      const data = (await githubRequest(
        token,
        "GET",
        `/repos/${str(args, "owner")}/${str(args, "repo")}/contents/${str(args, "path")}${ref}`
      )) as { content?: string; encoding?: string; name?: string };
      if (data.content && data.encoding === "base64") {
        return {
          name: data.name,
          content: Buffer.from(data.content, "base64").toString("utf8").slice(0, 100_000),
        };
      }
      return data;
    }
    case "search_code":
      return githubRequest(
        token,
        "GET",
        `/search/code?per_page=10&q=${encodeURIComponent(str(args, "q"))}`
      );
    default:
      throw new HttpError(422, "VALIDATION_ERROR", `Unknown GitHub tool "${tool}".`);
  }
}

const SLACK_API = "https://slack.com/api";

async function slackRequest(
  token: string,
  method: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const res = await fetch(`${SLACK_API}/${method}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(args),
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!res.ok || !data?.ok) {
    throw new HttpError(502, "TOOL_ERROR", `slack: ${data?.error ?? `HTTP ${res.status}`}`);
  }
  return data;
}

async function executeSlackTool(token: string, tool: string, args: Args): Promise<unknown> {
  switch (tool) {
    case "list_channels": {
      const data = (await slackRequest(token, "conversations.list", {
        limit: 50,
        exclude_archived: true,
      })) as { channels?: Array<Record<string, unknown>> };
      return (data.channels ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        isPrivate: c.is_private,
        numMembers: c.num_members,
      }));
    }
    case "read_channel": {
      const data = (await slackRequest(token, "conversations.history", {
        channel: str(args, "channel"),
        limit: 20,
      })) as { messages?: Array<Record<string, unknown>> };
      return (data.messages ?? []).map((m) => ({ user: m.user, text: m.text, ts: m.ts }));
    }
    case "post_message":
      return slackRequest(token, "chat.postMessage", {
        channel: str(args, "channel"),
        text: str(args, "text"),
      });
    default:
      throw new HttpError(422, "VALIDATION_ERROR", `Unknown Slack tool "${tool}".`);
  }
}

const GCAL_API = "https://www.googleapis.com/calendar/v3";

async function googleRequest(
  token: string,
  method: string,
  path: string,
  body?: unknown
): Promise<unknown> {
  const res = await fetch(`${GCAL_API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      (data as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
    throw new HttpError(502, "TOOL_ERROR", `google: ${message}`);
  }
  return data;
}

async function executeGoogleTool(token: string, tool: string, args: Args): Promise<unknown> {
  switch (tool) {
    case "list_events": {
      const timeMin = new Date().toISOString();
      const data = (await googleRequest(
        token,
        "GET",
        `/calendars/primary/events?maxResults=20&singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}`
      )) as { items?: Array<Record<string, unknown>> };
      return (data.items ?? []).map((e) => ({
        id: e.id,
        summary: e.summary,
        start: e.start,
        end: e.end,
        status: e.status,
      }));
    }
    case "create_event":
      return googleRequest(token, "POST", "/calendars/primary/events", {
        summary: str(args, "summary"),
        start: { dateTime: str(args, "start") },
        end: { dateTime: str(args, "end") },
        ...(typeof args.description === "string" ? { description: args.description } : {}),
      });
    default:
      throw new HttpError(422, "VALIDATION_ERROR", `Unknown Google tool "${tool}".`);
  }
}

/** HTTP MCP [P1]: credential-less JSON requests against the configured baseUrl. */
async function executeHttpTool(server: MCPServer, tool: string, args: Args): Promise<unknown> {
  const cfg = server.config as { baseUrl?: string };
  if (!cfg.baseUrl) throw new HttpError(422, "VALIDATION_ERROR", "HTTP server has no baseUrl.");
  if (tool !== "request") {
    throw new HttpError(422, "VALIDATION_ERROR", `Unknown HTTP tool "${tool}" (use "request").`);
  }
  const method = typeof args.method === "string" ? args.method.toUpperCase() : "GET";
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    throw new HttpError(422, "VALIDATION_ERROR", `Unsupported method ${method}.`);
  }
  const path = str(args, "path");
  if (!path.startsWith("/")) {
    throw new HttpError(422, "VALIDATION_ERROR", 'HTTP "path" must start with "/".');
  }
  const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}${path}`, {
    method,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: args.body !== undefined ? JSON.stringify(args.body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text.slice(0, 100_000),
  };
}

/** Browser MCP [P1]: fetches a page and returns trimmed text content. */
async function executeBrowserTool(tool: string, args: Args): Promise<unknown> {
  if (tool !== "fetch_page") {
    throw new HttpError(422, "VALIDATION_ERROR", `Unknown browser tool "${tool}" (use "fetch_page").`);
  }
  const url = str(args, "url");
  if (!/^https?:\/\//.test(url)) {
    throw new HttpError(422, "VALIDATION_ERROR", "url must be http(s).");
  }
  // `url` is fully agent-controlled — go through safeFetch so it can't be aimed
  // at loopback / private ranges / cloud metadata (directly or via a redirect).
  const res = await safeFetch(url, {
    headers: { "user-agent": "arken-agent-platform/1.0" },
  });
  const html = await res.text();
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { status: res.status, url, text: text.slice(0, 50_000) };
}

export async function executeRemoteTool(
  server: MCPServer,
  accessToken: string | null,
  tool: string,
  args: Args
): Promise<ToolResult> {
  let result: unknown;
  if (server.type === MCPServerType.GITHUB) {
    if (!accessToken) throw new HttpError(409, "NOT_CONNECTED", "GitHub server is not connected.");
    result = await executeGitHubTool(accessToken, tool, args);
  } else if (server.type === MCPServerType.SLACK) {
    if (!accessToken) throw new HttpError(409, "NOT_CONNECTED", "Slack server is not connected.");
    result = await executeSlackTool(accessToken, tool, args);
  } else if (server.type === MCPServerType.GOOGLE) {
    if (!accessToken) throw new HttpError(409, "NOT_CONNECTED", "Google server is not connected.");
    result = await executeGoogleTool(accessToken, tool, args);
  } else if (server.type === MCPServerType.HTTP) {
    result = await executeHttpTool(server, tool, args);
  } else if (server.type === MCPServerType.BROWSER) {
    result = await executeBrowserTool(tool, args);
  } else {
    throw new HttpError(422, "VALIDATION_ERROR", `${server.type} tools run inside the container.`);
  }
  const json = JSON.stringify(result ?? null);
  return { result, resultBytes: json.length };
}

/**
 * Run a native app action (github/slack/google) with an already-resolved token.
 * Shared by the MCP tool path AND the native flow engine, so an imported/native
 * flow can execute a named app action (e.g. github.create_issue) with the
 * workspace's stored credential — no Activepieces at runtime.
 */
export async function runProviderAction(
  type: MCPServerType,
  token: string,
  tool: string,
  args: Record<string, unknown>
): Promise<unknown> {
  if (type === MCPServerType.GITHUB) return executeGitHubTool(token, tool, args);
  if (type === MCPServerType.SLACK) return executeSlackTool(token, tool, args);
  if (type === MCPServerType.GOOGLE) return executeGoogleTool(token, tool, args);
  throw new HttpError(422, "VALIDATION_ERROR", `No native action runner for ${type}.`);
}
