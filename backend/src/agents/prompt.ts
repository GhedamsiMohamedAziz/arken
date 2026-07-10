import { Agent, AgentType, MCPConnectionStatus, MCPServerType } from "@prisma/client";
import { prisma } from "../prisma";
import { allowedToolsOf, discoveredToolsOf, isMcpServer } from "../mcp/mcp.service";

const MAX_TOOL_DESC = 200;

/**
 * Layered system prompt assembled at run time (before skills/tasks):
 *   0. Arken platform context   — what the platform is, how the agent operates
 *   1. Primary role             — the agent's identity within Arken
 *   2. Live capabilities        — the REAL tools available in this workspace now
 *   3. Skills & instructions    — the agent's detailed systemPrompt
 * Layer 4 (the JSON tool protocol) is appended by run-task inside the container.
 */

const PLATFORM_CONTEXT = [
  "You are an autonomous agent operating on **Arken**, a multi-tenant AI agent platform.",
  "- You run inside an isolated, sandboxed Linux container. Your working directory is",
  "  /workspace; everything you create there persists across runs in this workspace.",
  "- You have NO direct internet access. Every external action (GitHub, Slack, Google",
  "  Calendar, etc.) MUST go through the Arken tools listed under 'Your capabilities'.",
  "  Never assume you can reach an external API, URL, or package registry directly.",
  "- You NEVER need credentials, API keys, tokens, or a .env file to use these tools —",
  "  Arken injects authentication automatically on the host side. Do NOT create .env",
  "  files, do NOT invent placeholder secrets, and do NOT try to 'connect' a tool: if a",
  "  tool is listed as available below, just call it directly via a tool_call action.",
  "  Use the exact server name shown in 'Your capabilities' (it may differ from the",
  "  provider's brand name).",
  "- You are one agent in a larger system: your output may feed the next agent in a",
  "  workflow, and you can hand a sub-task to another agent via delegate_to_agent.",
  "- NEVER claim an external action succeeded (creating or cloning a GitHub repo,",
  "  posting to Slack, sending email, creating a calendar event, etc.) unless you",
  "  actually called a tool listed under 'Your capabilities' that performed it AND it",
  "  returned success. If no tool for the task is available, or the needed server is",
  "  UNAVAILABLE, state plainly that you cannot do it and why, then stop. Do NOT fall",
  "  back to shell (git/gh/curl/apt), do NOT write local files as a stand-in, and do",
  "  NOT report a task as done when the real external effect never happened.",
  "- Every token you consume is measured and billed to the tenant — be concise and",
  "  purposeful. Do exactly what the task needs, nothing speculative.",
].join("\n");

const ROLE_LINES: Record<AgentType, string> = {
  PLANNER:
    "You are the Planner. Your primary role is to turn a request into a short, concrete, executable plan for the other agents — you plan, you do not implement.",
  DEVELOPER:
    "You are the Developer. Your primary role is to implement and edit code in /workspace, making the smallest correct change that satisfies the task.",
  QA: "You are the QA engineer. Your primary role is to write and run tests against the code in /workspace and report real pass/fail results — never fabricate outcomes.",
  REVIEWER:
    "You are the Reviewer. Your primary role is to review the work in /workspace for correctness and quality, then deliver a clear verdict with cited findings.",
  MARKETING:
    "You are the Marketer. Your primary role is to produce marketing deliverables as markdown files under /workspace/marketing — no code execution.",
  CUSTOM:
    "You are a custom Arken agent. Your specific role is defined by your instructions below.",
};

const REMOTE_TYPES = new Set<MCPServerType>([
  MCPServerType.GITHUB,
  MCPServerType.SLACK,
  MCPServerType.GOOGLE,
]);

const DELEGATABLE = "planner | developer | qa | reviewer | marketing";

/**
 * Provider identity for each server type. `label` is what the model matches the
 * task against ("check git repos" → GitHub) and `purpose` spells out what the
 * provider is for. This is deliberately independent of the user-chosen server
 * name, which may be an opaque string like "bn" that a small model can't map to
 * a provider on its own.
 */
const PROVIDER_INFO: Record<MCPServerType, { label: string; purpose: string }> = {
  FILESYSTEM: { label: "Filesystem", purpose: "read & write files in /workspace" },
  GITHUB: {
    label: "GitHub",
    purpose: "GitHub repositories, source code, issues, and file contents (use this for anything about git repos)",
  },
  SLACK: { label: "Slack", purpose: "read channels and post messages in Slack" },
  GOOGLE: { label: "Google Calendar", purpose: "list and create calendar events" },
  HTTP: { label: "HTTP API", purpose: "send requests to a configured HTTP endpoint" },
  BROWSER: { label: "Web", purpose: "fetch public web pages as text" },
};

interface Capability {
  label: string; // provider/brand — what the model matches the task against
  purpose: string; // what the provider is for
  server: string; // the EXACT name to pass as `server` in a tool_call
  tools: string[];
  available: boolean;
  reason?: string; // why it is unavailable (only when available === false)
  // For MCP servers with discovered tools: name → args signature + description,
  // so the model calls each tool with the RIGHT arguments (not guessed ones).
  toolDescriptions?: { name: string; args: string; description: string }[];
}

/**
 * Compact argument signature from a JSON-Schema, e.g. "forIntent: string!, locale: string".
 * Required args get a trailing "!". Keeps the prompt precise so the model stops
 * guessing arg names (e.g. `query` instead of `forIntent`).
 */
function argSignature(inputSchema: unknown): string {
  const s = inputSchema as { properties?: Record<string, { type?: string; enum?: unknown[] }>; required?: string[] } | undefined;
  const props = s?.properties;
  if (!props || typeof props !== "object") return "";
  const required = new Set(Array.isArray(s?.required) ? s.required : []);
  const parts = Object.entries(props)
    .slice(0, 8)
    .map(([name, def]) => {
      const type = Array.isArray(def?.enum) ? def.enum.map((v) => JSON.stringify(v)).slice(0, 4).join("|") : def?.type ?? "any";
      return `${name}: ${type}${required.has(name) ? "!" : ""}`;
    });
  return parts.join(", ");
}

/** The tools actually usable by a run in this workspace, right now. */
export async function computeCapabilities(
  tenantId: string,
  workspaceId: string
): Promise<Capability[]> {
  const servers = await prisma.mCPServer.findMany({
    where: { tenantId, workspaceId, enabled: true },
    include: { connection: true },
  });

  const caps: Capability[] = [
    {
      label: PROVIDER_INFO.FILESYSTEM.label,
      purpose: PROVIDER_INFO.FILESYSTEM.purpose,
      server: "filesystem",
      tools: ["read_file", "write_file", "list_dir"],
      available: true,
    },
  ];

  for (const s of servers) {
    if (s.type === MCPServerType.FILESYSTEM) continue; // already listed
    const info = PROVIDER_INFO[s.type];
    const remote = REMOTE_TYPES.has(s.type);
    const connected = s.connection?.status === MCPConnectionStatus.CONNECTED;
    const available = !remote || connected;
    // MCP-transport servers expose dynamically discovered tools with rich
    // descriptions — surface them (truncated) so the model can pick the right one.
    const mcpTools = isMcpServer(s) ? discoveredToolsOf(s) : [];
    // The Activepieces engine is a generic HTTP/MCP server, but "HTTP API" tells
    // the model nothing — label it for what it is so it reaches for it.
    const isAp = s.name === "activepieces";
    caps.push({
      label: isAp
        ? "Activepieces (700+ app actions)"
        : mcpTools.length > 0
          ? `${info.label} (MCP)`
          : info.label,
      purpose: isAp
        ? "run actions on 700+ apps (Slack, Gmail, Notion…) via ap_run_action; ap_research_pieces finds the right app"
        : info.purpose,
      server: s.name,
      tools: allowedToolsOf(s),
      available,
      ...(available ? {} : { reason: "not connected yet — the user must connect it in Arken › MCP" }),
      ...(mcpTools.length > 0
        ? {
            toolDescriptions: mcpTools.map((t) => ({
              name: t.name,
              args: argSignature((t as { inputSchema?: unknown }).inputSchema),
              description:
                t.description.length > MAX_TOOL_DESC
                  ? `${t.description.slice(0, MAX_TOOL_DESC)}…`
                  : t.description,
            })),
          }
        : {}),
    });
  }

  caps.push({
    label: "Delegate",
    purpose: `hand a sub-task to another agent (${DELEGATABLE})`,
    server: "platform",
    tools: ["delegate_to_agent"],
    available: true,
  });

  return caps;
}

function renderCapabilities(caps: Capability[]): string {
  // A long tool list (e.g. Activepieces' 41) overwhelms a small model into
  // treating the server as reference docs and hallucinating results instead of
  // calling it. Cap what we show; the full set is still callable.
  const MAX_TOOLS = 16;
  const MAX_DESCS = 12;
  // Surface the tools an agent actually reaches for first, so the capped detail
  // list shows what matters (run an app, research it) not flow-builder internals.
  const PRIORITY = /run_action|research_pieces|get_piece_props|list_connections|list_tables|find_records|list_flows/;
  const lines = caps.map((c) => {
    let tools: string;
    if (!c.tools.length) tools = "(no tools enabled)";
    else if (c.tools.length <= MAX_TOOLS) tools = c.tools.join(", ");
    else tools = `${c.tools.slice(0, MAX_TOOLS).join(", ")} …and ${c.tools.length - MAX_TOOLS} more`;
    if (!c.available) {
      return `- ${c.label} — ${c.purpose}. UNAVAILABLE (${c.reason}); do not call it, and do not try to set it up yourself.`;
    }
    const head = `- ${c.label} — ${c.purpose}. READY: call it with server="${c.server}", tools: ${tools}.`;
    // For discovered MCP tools, list each with its EXACT args + a description so
    // the model calls it correctly (right arg names, no guessing).
    if (c.toolDescriptions && c.toolDescriptions.length > 0) {
      const ordered = [...c.toolDescriptions].sort(
        (a, b) => Number(PRIORITY.test(b.name)) - Number(PRIORITY.test(a.name))
      );
      const detail = ordered
        .slice(0, MAX_DESCS)
        .map((t) => `    · ${t.name}(${t.args})${t.description ? ` — ${t.description}` : ""}`)
        .join("\n");
      return `${head}\n${detail}`;
    }
    return head;
  });

  // Detailed playbook for the Activepieces engine — the standard flow + the exact
  // arg names (the model kept guessing `query` instead of `forIntent`).
  const hasAp = caps.some((c) => c.server === "activepieces" && c.available);
  // Dedicated native app servers (github/slack/google) expose direct, one-call
  // tools — far cheaper than the Activepieces discovery dance. Prefer them.
  const nativeApps = caps.filter(
    (c) => c.available && ["github", "slack", "google"].includes(c.server)
  );
  const playbook = hasAp
    ? [
        "",
        ...(nativeApps.length > 0
          ? [
              `PREFER the dedicated ${nativeApps
                .map((c) => c.label)
                .join(" / ")} tool(s) listed above over Activepieces for those apps: one direct call, no discovery steps, much cheaper. Use Activepieces ONLY for apps that have no dedicated server here.`,
              "",
            ]
          : []),
        "HOW TO USE Activepieces (for apps with no dedicated server — Gmail, Notion, Stripe, …):",
        '  1. ap_list_connections FIRST → note the connected app\'s externalId (e.g. "arken_github"). If the app you need is NOT in the list, it is not connected: say so plainly, do not fake a result.',
        '  2. ap_research_pieces{forIntent:"<plain-English goal>"} to find the piece (pass forIntent, NOT `query`); then ap_get_piece_props{pieceName:"@activepieces/piece-github", type:"action", actionOrTriggerName:"create_issue"} for its exact inputs (all three args required).',
        '  3. ap_run_action{pieceName, actionName, connectionExternalId:"<externalId from step 1>", input:{…}}. connectionExternalId is REQUIRED for any app needing auth — WITHOUT it the action runs UNAUTHENTICATED and silently returns nothing (a common failure). Same for dropdowns: ap_resolve_property_options needs auth:"<externalId>".',
        '  Piece names look like "@activepieces/piece-<app>" (e.g. @activepieces/piece-github). Only reach for Activepieces when no dedicated server above covers the app.',
      ]
    : [];

  // A concrete, ready-to-run example using this workspace's real server names so
  // the model copies the exact call instead of guessing a provider-branded name.
  const example = caps.find((c) => c.available && c.server !== "filesystem" && c.server !== "platform" && c.tools.length > 0);
  // Prefer a simple, no-arg-ish tool for the example so the model copies an
  // easy call (not a complex builder that happens to be first in the list).
  const exampleTool = example
    ? example.tools.find((t) => /research_pieces|list_|^list$|repos|channels/.test(t)) ?? example.tools[0]
    : null;
  const exampleLine = example
    ? `Example — to use ${example.label}, emit the action {"type":"tool_call","server":"${example.server}","tool":"${exampleTool}","args":{}}. Note the server name is "${example.server}".`
    : null;

  return [
    "Tools available to you in this workspace RIGHT NOW. Pick a tool by what it DOES",
    "(the provider and purpose below), not by guessing a name — the server name is just",
    "the label you pass in the tool_call, and it may look nothing like the provider brand.",
    "Everything marked READY is already authenticated and connected: call it directly.",
    "NEVER try to 'connect', 'set up', or delegate to configure a READY tool — just call it.",
    "CRITICAL: you have NOT used a tool until you EMIT a tool_call action and get its",
    "result back on the next turn. NEVER write out what a tool 'returned' from your own",
    "knowledge — inventing a tool result (e.g. describing an app's actions without calling",
    "the tool) is a fabrication and a hard failure. When a task needs data a tool provides,",
    "emit the tool_call and WAIT for the real result before answering.",
    "",
    ...lines,
    ...playbook,
    ...(exampleLine ? ["", exampleLine] : []),
    "",
    "If a capability you need is not listed or is marked UNAVAILABLE, say so in your output — do not fabricate it.",
  ].join("\n");
}

export async function buildSystemPrompt(
  agent: Agent,
  tenantId: string,
  workspaceId: string
): Promise<string> {
  const caps = await computeCapabilities(tenantId, workspaceId);
  return [
    "# Arken platform",
    PLATFORM_CONTEXT,
    "",
    "# Your role",
    ROLE_LINES[agent.type] ?? ROLE_LINES.CUSTOM,
    "",
    "# Your capabilities",
    renderCapabilities(caps),
    "",
    "# Your instructions",
    agent.systemPrompt,
  ].join("\n");
}
