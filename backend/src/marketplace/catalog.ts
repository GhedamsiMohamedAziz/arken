import type { FlowDefinition } from "./flow-engine";

/**
 * Starter marketplace catalog — a curated set of real, Activepieces-style
 * automation templates expressed in Arken's native flow definition. These are
 * seeded into `MarketplaceTemplate` so the marketplace works out of the box;
 * the Activepieces importer (import.ts) tops the catalog up with the full AP
 * library once an AP source is reachable.
 *
 * Templates lean on native pieces (`http`, `transform`, `condition`, `delay`,
 * `log`) and delegate genuinely AI/complex steps to the `agent` bridge, so
 * every one runs on Arken with no Activepieces dependency at runtime.
 */

export interface CatalogTemplate {
  /** Stable id; `starter:` prefixed so AP-imported ids never collide. */
  externalId: string;
  name: string;
  description: string;
  category: string;
  icon: string; // emoji
  tags: string[];
  definition: FlowDefinition;
}

export const STARTER_CATALOG: CatalogTemplate[] = [
  {
    externalId: "starter:github-issue-triage",
    name: "GitHub issue → triage & plan",
    description:
      "When an issue is labeled, draft an implementation plan with an agent and post it back as a comment.",
    category: "Engineering",
    icon: "🐙",
    tags: ["github", "issues", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "github", settings: { event: "issues" } },
      steps: [
        {
          id: "only_labeled",
          name: "Only when labeled 'arken'",
          piece: "condition",
          inputs: { first: "{{trigger.action}}", operator: "equals", second: "labeled" },
        },
        {
          id: "plan",
          name: "Draft an implementation plan",
          piece: "agent",
          inputs: {
            task: "Draft a concise implementation plan for this GitHub issue: {{trigger.title}} — {{trigger.body}}",
          },
        },
        {
          id: "comment",
          name: "Post the plan as a comment",
          piece: "http",
          inputs: {
            method: "POST",
            url: "{{trigger.url}}/comments",
            body: { body: "{{steps.plan}}" },
          },
        },
      ],
    },
  },
  {
    externalId: "starter:lead-enrich-notify",
    name: "New lead → enrich & notify sales",
    description:
      "Enrich an inbound lead with an agent, then post a formatted summary to your sales Slack channel.",
    category: "Sales",
    icon: "🎯",
    tags: ["leads", "slack", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "enrich",
          name: "Enrich the lead",
          piece: "agent",
          inputs: {
            task: "Enrich this lead and produce a 3-line qualification summary: {{trigger.body}}",
          },
        },
        {
          id: "notify",
          name: "Post to Slack",
          piece: "http",
          inputs: {
            method: "POST",
            url: "https://slack.example/webhook",
            body: { text: "New lead:\n{{steps.enrich}}" },
          },
        },
      ],
    },
  },
  {
    externalId: "starter:daily-standup-digest",
    name: "Daily standup digest",
    description:
      "Every weekday morning, summarize yesterday's activity with an agent and post it to Slack.",
    category: "Productivity",
    icon: "☀️",
    tags: ["cron", "slack", "digest"],
    definition: {
      trigger: { type: "cron", settings: { cron: "0 9 * * 1-5", timezone: "UTC" } },
      steps: [
        {
          id: "summarize",
          name: "Summarize activity",
          piece: "agent",
          inputs: { task: "Summarize the team's open PRs and issues into a short standup digest." },
        },
        {
          id: "post",
          name: "Post the digest",
          piece: "http",
          inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "{{steps.summarize}}" } },
        },
      ],
    },
  },
  {
    externalId: "starter:form-to-crm",
    name: "Form submission → CRM record",
    description: "Map an inbound form submission into your CRM's shape and create the record.",
    category: "Sales",
    icon: "📝",
    tags: ["forms", "crm", "http"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "map",
          name: "Map to CRM fields",
          piece: "transform",
          inputs: {
            value: {
              name: "{{trigger.body.name}}",
              email: "{{trigger.body.email}}",
              company: "{{trigger.body.company}}",
              source: "web-form",
            },
          },
        },
        {
          id: "create",
          name: "Create the CRM record",
          piece: "http",
          inputs: { method: "POST", url: "https://crm.example/api/contacts", body: "{{steps.map}}" },
        },
      ],
    },
  },
  {
    externalId: "starter:competitor-watch",
    name: "Weekly competitor watch",
    description:
      "Fetch a competitor page weekly, summarize what changed with an agent, and share it to Slack.",
    category: "Marketing",
    icon: "🔭",
    tags: ["cron", "research", "ai"],
    definition: {
      trigger: { type: "cron", settings: { cron: "0 7 * * 1", timezone: "UTC" } },
      steps: [
        { id: "fetch", name: "Fetch the page", piece: "http", inputs: { method: "GET", url: "https://competitor.example/pricing" } },
        {
          id: "digest",
          name: "Summarize changes",
          piece: "agent",
          inputs: { task: "Summarize notable changes on this competitor page:\n{{steps.fetch.body}}" },
        },
        { id: "share", name: "Share to Slack", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "{{steps.digest}}" } } },
      ],
    },
  },
  {
    externalId: "starter:support-email-triage",
    name: "Support email → auto-categorize",
    description:
      "Categorize an inbound support email with an agent and open a ticket with the right priority.",
    category: "Support",
    icon: "📨",
    tags: ["gmail", "support", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "gmail" },
      steps: [
        {
          id: "classify",
          name: "Categorize the email",
          piece: "agent",
          inputs: { task: "Categorize this support email (bug/billing/how-to) and suggest a priority:\n{{trigger.text}}" },
        },
        {
          id: "ticket",
          name: "Open a ticket",
          piece: "http",
          inputs: { method: "POST", url: "https://support.example/api/tickets", body: { summary: "{{steps.classify}}", from: "{{trigger.user}}" } },
        },
      ],
    },
  },
  {
    externalId: "starter:welcome-sequence",
    name: "New signup → welcome email",
    description: "Wait a beat after signup, then send a personalized welcome email.",
    category: "Marketing",
    icon: "👋",
    tags: ["onboarding", "email", "delay"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        { id: "wait", name: "Wait 5 minutes", piece: "delay", inputs: { ms: 300000 } },
        {
          id: "compose",
          name: "Personalize the email",
          piece: "agent",
          inputs: { task: "Write a warm 4-sentence welcome email for {{trigger.body.name}}." },
        },
        { id: "send", name: "Send the email", piece: "http", inputs: { method: "POST", url: "https://email.example/api/send", body: { to: "{{trigger.body.email}}", html: "{{steps.compose}}" } } },
      ],
    },
  },
  {
    externalId: "starter:pr-ai-review",
    name: "PR opened → AI review",
    description: "When a pull request opens, have an agent review it and post the review as a comment.",
    category: "Engineering",
    icon: "🔍",
    tags: ["github", "code-review", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "github", settings: { event: "pull_request" } },
      steps: [
        { id: "opened", name: "Only on 'opened'", piece: "condition", inputs: { first: "{{trigger.action}}", operator: "equals", second: "opened" } },
        { id: "review", name: "Review the PR", piece: "agent", inputs: { task: "Review this pull request and list risks + suggestions: {{trigger.title}} — {{trigger.url}}" } },
        { id: "post", name: "Post the review", piece: "http", inputs: { method: "POST", url: "{{trigger.url}}/reviews", body: { body: "{{steps.review}}", event: "COMMENT" } } },
      ],
    },
  },
  {
    externalId: "starter:backup-healthcheck",
    name: "Nightly backup healthcheck",
    description:
      "Trigger a backup each night, then alert Slack on success or failure based on the response.",
    category: "Engineering",
    icon: "🛡️",
    tags: ["cron", "ops", "http"],
    definition: {
      trigger: { type: "cron", settings: { cron: "0 2 * * *", timezone: "UTC" } },
      steps: [
        { id: "run_backup", name: "Trigger backup", piece: "http", inputs: { method: "POST", url: "https://ops.example/api/backups/run" } },
        { id: "ok", name: "Succeeded?", piece: "condition", inputs: { first: "{{steps.run_backup.status}}", operator: "equals", second: "200" } },
        { id: "alert", name: "Notify Slack", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "Nightly backup finished with status {{steps.run_backup.status}}." } } },
      ],
    },
  },
  {
    externalId: "starter:ticket-route-priority",
    name: "Support ticket → route by priority",
    description:
      "Classify an inbound ticket, then branch: urgent ones page on-call, everything else opens a normal ticket.",
    category: "Support",
    icon: "🚦",
    tags: ["support", "routing", "branch"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "classify",
          name: "Classify priority",
          piece: "agent",
          inputs: { task: "Classify this ticket's priority (urgent or normal): {{trigger.body.subject}}" },
        },
        {
          id: "route",
          name: "Route by priority",
          piece: "branch",
          inputs: { first: "{{trigger.body.priority}}", operator: "equals", second: "urgent" },
          branches: {
            whenTrue: [
              {
                id: "page",
                name: "Page on-call",
                piece: "http",
                inputs: { method: "POST", url: "https://oncall.example/page", body: { text: "Urgent: {{trigger.body.subject}}" } },
              },
            ],
            whenFalse: [
              {
                id: "queue",
                name: "Open a normal ticket",
                piece: "http",
                inputs: { method: "POST", url: "https://support.example/api/tickets", body: { subject: "{{trigger.body.subject}}" } },
              },
            ],
          },
        },
      ],
    },
  },
  {
    externalId: "starter:order-tally",
    name: "Order received → tally total",
    description:
      "Compute an order's total (quantity × price) and log a formatted summary — entirely with native pieces, no agent or external call.",
    category: "Sales",
    icon: "🧮",
    tags: ["orders", "math", "native"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "total",
          name: "Compute total",
          piece: "math",
          inputs: { operation: "multiply", a: "{{trigger.body.qty}}", b: "{{trigger.body.price}}" },
        },
        {
          id: "summary",
          name: "Format a summary",
          piece: "text",
          inputs: {
            operation: "concat",
            parts: ["Order ", "{{trigger.body.id}}", " total: $", "{{steps.total.result}}"],
            separator: "",
          },
        },
        { id: "record", name: "Log the summary", piece: "log", inputs: { message: "{{steps.summary}}" } },
      ],
    },
  },
  {
    externalId: "starter:error-to-issue",
    name: "Error alert → GitHub issue",
    description: "Turn an inbound error alert into a well-formed GitHub issue and ping the on-call channel.",
    category: "Support",
    icon: "🚨",
    tags: ["sentry", "github", "oncall"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "shape",
          name: "Shape the issue",
          piece: "transform",
          inputs: { value: { title: "[alert] {{trigger.body.title}}", body: "Fingerprint: {{trigger.body.culprit}}\n\n{{trigger.body.message}}", labels: ["incident"] } },
        },
        { id: "issue", name: "Create GitHub issue", piece: "http", inputs: { method: "POST", url: "https://api.github.com/repos/your-org/your-repo/issues", body: "{{steps.shape}}" } },
        { id: "ping", name: "Ping on-call", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "New incident issue: {{steps.issue.body.html_url}}" } } },
      ],
    },
  },
  {
    externalId: "starter:invoice-paid-ledger",
    name: "Invoice paid → update ledger",
    description:
      "Parse an invoice-paid webhook, compute net after fees, and record a ledger line — fully native (json → math → log).",
    category: "Finance",
    icon: "💰",
    tags: ["stripe", "ledger", "native"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "fee",
          name: "Compute processor fee (2.9%)",
          piece: "math",
          inputs: { operation: "multiply", a: "{{trigger.body.amount}}", b: 0.029 },
        },
        {
          id: "net",
          name: "Net after fee",
          piece: "math",
          inputs: { operation: "subtract", a: "{{trigger.body.amount}}", b: "{{steps.fee.result}}" },
        },
        {
          id: "line",
          name: "Format ledger line",
          piece: "text",
          inputs: {
            operation: "concat",
            parts: ["Invoice ", "{{trigger.body.id}}", " → net $", "{{steps.net.result}}"],
            separator: "",
          },
        },
        { id: "record", name: "Post to the ledger", piece: "log", inputs: { message: "{{steps.line}}" } },
      ],
    },
  },
  {
    externalId: "starter:daily-revenue-rollup",
    name: "Daily revenue rollup",
    description:
      "Each morning, pull yesterday's orders, sum them line by line with a loop, and post an agent-written revenue note to Slack.",
    category: "Finance",
    icon: "📈",
    tags: ["cron", "loop", "revenue"],
    definition: {
      trigger: { type: "cron", settings: { cron: "0 8 * * *", timezone: "UTC" } },
      steps: [
        { id: "orders", name: "Fetch yesterday's orders", piece: "http", inputs: { method: "GET", url: "https://billing.example/api/orders?since=yesterday" } },
        {
          id: "each",
          name: "Tally each order",
          piece: "loop",
          inputs: { items: "{{steps.orders.body.orders}}" },
          loop: [
            { id: "tally", name: "Log order #{{index}}", piece: "log", inputs: { message: "Order {{item.id}}: ${{item.total}}" } },
          ],
        },
        {
          id: "note",
          name: "Write a revenue note",
          piece: "agent",
          inputs: { task: "Write a one-paragraph revenue summary for these orders:\n{{steps.orders.body.orders}}" },
        },
        { id: "share", name: "Post to #finance", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "{{steps.note}}" } } },
      ],
    },
  },
  {
    externalId: "starter:expense-policy-check",
    name: "Expense submitted → policy check",
    description:
      "Branch on the expense amount: anything over $500 goes to an agent for a policy review, smaller ones auto-approve.",
    category: "Finance",
    icon: "🧾",
    tags: ["expenses", "branch", "approval"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "gate",
          name: "Over $500?",
          piece: "branch",
          inputs: { first: "{{trigger.body.amount}}", operator: "greater_than", second: 500 },
          branches: {
            whenTrue: [
              { id: "review", name: "Policy review", piece: "agent", inputs: { task: "Review this expense against our T&E policy and flag any issues: {{trigger.body}}" } },
              { id: "escalate", name: "Send to finance", piece: "http", inputs: { method: "POST", url: "https://finance.example/api/reviews", body: { note: "{{steps.review}}", expense: "{{trigger.body.id}}" } } },
            ],
            whenFalse: [
              { id: "approve", name: "Auto-approve", piece: "http", inputs: { method: "POST", url: "https://finance.example/api/expenses/{{trigger.body.id}}/approve" } },
            ],
          },
        },
      ],
    },
  },
  {
    externalId: "starter:new-hire-onboarding",
    name: "New hire → onboarding checklist",
    description:
      "When HR adds a new hire, loop over the onboarding checklist and create a task for each item.",
    category: "HR",
    icon: "🧑‍💼",
    tags: ["onboarding", "loop", "tasks"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "checklist",
          name: "Standard checklist",
          piece: "transform",
          inputs: { value: ["Create email account", "Grant repo access", "Ship laptop", "Schedule 1:1", "Assign onboarding buddy"] },
        },
        {
          id: "tasks",
          name: "Create each task",
          piece: "loop",
          inputs: { items: "{{steps.checklist}}" },
          loop: [
            { id: "task", name: "Task #{{index}}", piece: "http", inputs: { method: "POST", url: "https://tasks.example/api/tasks", body: { title: "{{item}}", assignee: "{{trigger.body.manager}}", for: "{{trigger.body.name}}" } } },
          ],
        },
        {
          id: "welcome",
          name: "Draft a welcome note",
          piece: "agent",
          inputs: { task: "Write a warm welcome message for our new hire {{trigger.body.name}} joining as {{trigger.body.role}}." },
        },
      ],
    },
  },
  {
    externalId: "starter:pto-request-route",
    name: "PTO request → route for approval",
    description:
      "Branch a time-off request: long absences (5+ days) need manager sign-off, short ones are auto-acknowledged.",
    category: "HR",
    icon: "🌴",
    tags: ["pto", "branch", "approval"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "route",
          name: "5+ days?",
          piece: "branch",
          inputs: { first: "{{trigger.body.days}}", operator: "greater_than", second: 4 },
          branches: {
            whenTrue: [
              { id: "notify_mgr", name: "Ask manager to approve", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "{{trigger.body.name}} requests {{trigger.body.days}} days off — approve?" } } },
            ],
            whenFalse: [
              { id: "ack", name: "Auto-acknowledge", piece: "http", inputs: { method: "POST", url: "https://hr.example/api/pto/{{trigger.body.id}}/acknowledge" } },
            ],
          },
        },
      ],
    },
  },
  {
    externalId: "starter:etl-nightly",
    name: "Nightly ETL → transform & load",
    description:
      "Pull a source feed each night, keep only the active records with a filter, then load each one downstream in a loop.",
    category: "Data",
    icon: "🗄️",
    tags: ["cron", "filter", "loop", "etl"],
    definition: {
      trigger: { type: "cron", settings: { cron: "0 3 * * *", timezone: "UTC" } },
      steps: [
        { id: "extract", name: "Extract source feed", piece: "http", inputs: { method: "GET", url: "https://source.example/api/records" } },
        {
          id: "active",
          name: "Keep active records",
          piece: "filter",
          inputs: { items: "{{steps.extract.body.records}}", field: "status", operator: "equals", value: "active" },
        },
        {
          id: "load",
          name: "Load each record",
          piece: "loop",
          inputs: { items: "{{steps.active}}" },
          loop: [
            { id: "upsert", name: "Upsert #{{index}}", piece: "http", inputs: { method: "POST", url: "https://warehouse.example/api/upsert", body: "{{item}}" } },
          ],
        },
      ],
    },
  },
  {
    externalId: "starter:csv-enrich",
    name: "CSV rows → filter & enrich",
    description:
      "Filter uploaded rows to just the ones missing a segment, then have an agent enrich each with a loop.",
    category: "Data",
    icon: "🧬",
    tags: ["filter", "loop", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "todo",
          name: "Rows missing a segment",
          piece: "filter",
          inputs: { items: "{{trigger.body.rows}}", field: "segment", operator: "is_empty" },
        },
        {
          id: "enrich",
          name: "Enrich each row",
          piece: "loop",
          inputs: { items: "{{steps.todo}}" },
          loop: [
            { id: "seg", name: "Segment row #{{index}}", piece: "agent", inputs: { task: "Assign a market segment to this account: {{item.company}} ({{item.domain}})." } },
          ],
        },
      ],
    },
  },
  {
    externalId: "starter:weekly-kpi-digest",
    name: "Weekly KPI digest",
    description:
      "Every Monday, pull the metrics endpoint and have an agent turn the numbers into a crisp exec digest for Slack.",
    category: "Analytics",
    icon: "📊",
    tags: ["cron", "metrics", "ai"],
    definition: {
      trigger: { type: "cron", settings: { cron: "0 8 * * 1", timezone: "UTC" } },
      steps: [
        { id: "metrics", name: "Fetch weekly metrics", piece: "http", inputs: { method: "GET", url: "https://metrics.example/api/weekly" } },
        { id: "digest", name: "Write the exec digest", piece: "agent", inputs: { task: "Turn these weekly KPIs into a 5-bullet exec digest with trend callouts:\n{{steps.metrics.body}}" } },
        { id: "post", name: "Post to #leadership", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "{{steps.digest}}" } } },
      ],
    },
  },
  {
    externalId: "starter:anomaly-investigate",
    name: "Metric anomaly → investigate",
    description:
      "When a metric crosses its threshold, an agent investigates the likely cause and posts findings to the on-call channel.",
    category: "Analytics",
    icon: "📉",
    tags: ["alerting", "condition", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        { id: "breached", name: "Threshold breached?", piece: "condition", inputs: { first: "{{trigger.body.value}}", operator: "greater_than", second: "{{trigger.body.threshold}}" } },
        { id: "investigate", name: "Investigate the spike", piece: "agent", inputs: { task: "Metric {{trigger.body.metric}} hit {{trigger.body.value}} (threshold {{trigger.body.threshold}}). List the 3 most likely causes and a first check for each." } },
        { id: "alert", name: "Post findings", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "⚠️ {{trigger.body.metric}} anomaly:\n{{steps.investigate}}" } } },
      ],
    },
  },
  {
    externalId: "starter:deploy-changelog",
    name: "Deploy finished → changelog",
    description:
      "After a deploy, have an agent draft a human-readable changelog from the commit list and publish it.",
    category: "DevOps",
    icon: "🚀",
    tags: ["ci", "changelog", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        { id: "notes", name: "Draft the changelog", piece: "agent", inputs: { task: "Write a concise, user-facing changelog for release {{trigger.body.version}} from these commits:\n{{trigger.body.commits}}" } },
        { id: "publish", name: "Publish the changelog", piece: "http", inputs: { method: "POST", url: "https://docs.example/api/changelog", body: { version: "{{trigger.body.version}}", body: "{{steps.notes}}" } } },
      ],
    },
  },
  {
    externalId: "starter:healthcheck-autorestart",
    name: "Health check → auto-restart",
    description:
      "Poll a service every 5 minutes; if it isn't returning 200, trigger a restart and alert the team.",
    category: "DevOps",
    icon: "❤️‍🩹",
    tags: ["cron", "ops", "condition"],
    definition: {
      trigger: { type: "cron", settings: { cron: "*/5 * * * *", timezone: "UTC" } },
      steps: [
        { id: "probe", name: "Probe the service", piece: "http", inputs: { method: "GET", url: "https://app.example/healthz" } },
        {
          id: "down",
          name: "Not healthy?",
          piece: "branch",
          inputs: { first: "{{steps.probe.status}}", operator: "not_equals", second: "200" },
          branches: {
            whenTrue: [
              { id: "restart", name: "Trigger restart", piece: "http", inputs: { method: "POST", url: "https://ops.example/api/services/app/restart" } },
              { id: "alert", name: "Alert the team", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "🔁 app unhealthy (status {{steps.probe.status}}) — restart triggered." } } },
            ],
          },
        },
      ],
    },
  },
  {
    externalId: "starter:inventory-reorder",
    name: "Inventory low → reorder",
    description:
      "On a stock-level webhook, compute the reorder quantity up to par and place a purchase order when below threshold.",
    category: "Operations",
    icon: "📦",
    tags: ["inventory", "math", "condition"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        { id: "low", name: "Below reorder point?", piece: "condition", inputs: { first: "{{trigger.body.onHand}}", operator: "less_than", second: "{{trigger.body.reorderPoint}}" } },
        { id: "qty", name: "Quantity up to par", piece: "math", inputs: { operation: "subtract", a: "{{trigger.body.par}}", b: "{{trigger.body.onHand}}" } },
        { id: "po", name: "Place purchase order", piece: "http", inputs: { method: "POST", url: "https://erp.example/api/purchase-orders", body: { sku: "{{trigger.body.sku}}", quantity: "{{steps.qty.result}}" } } },
      ],
    },
  },
  {
    externalId: "starter:scheduled-report-email",
    name: "Scheduled report → email",
    description:
      "Generate a period-stamped report each week with an agent and email it to stakeholders.",
    category: "Operations",
    icon: "🗓️",
    tags: ["cron", "date", "reporting"],
    definition: {
      trigger: { type: "cron", settings: { cron: "0 6 * * 1", timezone: "UTC" } },
      steps: [
        { id: "stamp", name: "Today's date", piece: "date", inputs: { operation: "format", value: "{{trigger.firedAt}}", format: "long" } },
        { id: "report", name: "Compose the report", piece: "agent", inputs: { task: "Write this week's operations report (headline + 4 bullets) as of {{steps.stamp}}." } },
        { id: "email", name: "Email stakeholders", piece: "http", inputs: { method: "POST", url: "https://email.example/api/send", body: { to: "ops-stakeholders@example.com", subject: "Weekly ops report — {{steps.stamp}}", html: "{{steps.report}}" } } },
      ],
    },
  },
  {
    externalId: "starter:blog-crosspost",
    name: "New blog post → cross-post",
    description:
      "When a post is published, loop over your social channels and syndicate a tailored blurb to each.",
    category: "Marketing",
    icon: "📣",
    tags: ["content", "loop", "social"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        {
          id: "channels",
          name: "Target channels",
          piece: "transform",
          inputs: { value: ["twitter", "linkedin", "mastodon"] },
        },
        {
          id: "blurb",
          name: "Write a share blurb",
          piece: "agent",
          inputs: { task: "Write a punchy 2-sentence share blurb for this blog post: {{trigger.body.title}} — {{trigger.body.url}}" },
        },
        {
          id: "syndicate",
          name: "Post to each channel",
          piece: "loop",
          inputs: { items: "{{steps.channels}}" },
          loop: [
            { id: "share", name: "Share to {{item}}", piece: "http", inputs: { method: "POST", url: "https://social.example/api/{{item}}/post", body: { text: "{{steps.blurb}} {{trigger.body.url}}" } } },
          ],
        },
      ],
    },
  },
  {
    externalId: "starter:deal-won-handoff",
    name: "Deal won → celebrate & hand off",
    description:
      "Post a win to Slack, then branch on deal size: enterprise deals open a white-glove onboarding, the rest go to self-serve.",
    category: "Sales",
    icon: "🏆",
    tags: ["crm", "branch", "handoff"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        { id: "celebrate", name: "Post the win", piece: "http", inputs: { method: "POST", url: "https://slack.example/webhook", body: { text: "🎉 Closed {{trigger.body.name}} — ${{trigger.body.amount}}!" } } },
        {
          id: "handoff",
          name: "Enterprise deal?",
          piece: "branch",
          inputs: { first: "{{trigger.body.amount}}", operator: "greater_than", second: 25000 },
          branches: {
            whenTrue: [
              { id: "wg", name: "Open white-glove onboarding", piece: "http", inputs: { method: "POST", url: "https://cs.example/api/onboardings", body: { account: "{{trigger.body.name}}", tier: "white-glove" } } },
            ],
            whenFalse: [
              { id: "ss", name: "Trigger self-serve onboarding", piece: "http", inputs: { method: "POST", url: "https://cs.example/api/onboardings", body: { account: "{{trigger.body.name}}", tier: "self-serve" } } },
            ],
          },
        },
      ],
    },
  },
  {
    externalId: "starter:csat-escalate",
    name: "Low CSAT → escalate",
    description:
      "When a survey scores 2 or below, an agent drafts a recovery plan and it's routed to a success manager.",
    category: "Support",
    icon: "😟",
    tags: ["csat", "condition", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        { id: "low", name: "Score ≤ 2?", piece: "condition", inputs: { first: "{{trigger.body.score}}", operator: "less_than", second: 3 } },
        { id: "plan", name: "Draft a recovery plan", piece: "agent", inputs: { task: "A customer rated us {{trigger.body.score}}/5 and said: \"{{trigger.body.comment}}\". Draft a 3-step recovery plan." } },
        { id: "route", name: "Assign to success manager", piece: "http", inputs: { method: "POST", url: "https://cs.example/api/escalations", body: { account: "{{trigger.body.account}}", plan: "{{steps.plan}}" } } },
      ],
    },
  },
  {
    externalId: "starter:meeting-action-items",
    name: "Meeting ended → action items",
    description:
      "Extract action items from a meeting transcript, parse them as JSON, and create a task for each in a loop.",
    category: "Productivity",
    icon: "✅",
    tags: ["meetings", "json", "loop"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        { id: "extract", name: "Extract action items", piece: "agent", inputs: { task: "Extract action items from this transcript and return ONLY a JSON array of strings:\n{{trigger.body.transcript}}" } },
        { id: "items", name: "Parse the JSON", piece: "json", inputs: { operation: "parse", value: "{{steps.extract}}" } },
        {
          id: "create",
          name: "Create each task",
          piece: "loop",
          inputs: { items: "{{steps.items}}" },
          loop: [
            { id: "task", name: "Task #{{index}}", piece: "http", inputs: { method: "POST", url: "https://tasks.example/api/tasks", body: { title: "{{item}}", source: "meeting {{trigger.body.id}}" } } },
          ],
        },
      ],
    },
  },
  {
    externalId: "starter:dependency-alert-triage",
    name: "Dependency alert → triage",
    description:
      "Turn a vulnerability alert into a triaged, actionable GitHub issue with an agent-written remediation.",
    category: "Engineering",
    icon: "🧷",
    tags: ["security", "github", "ai"],
    definition: {
      trigger: { type: "webhook", piece: "webhook" },
      steps: [
        { id: "triage", name: "Assess severity & fix", piece: "agent", inputs: { task: "Triage this dependency alert — severity, blast radius, and the exact upgrade to apply:\n{{trigger.body}}" } },
        { id: "issue", name: "Open a triaged issue", piece: "http", inputs: { method: "POST", url: "https://api.github.com/repos/your-org/your-repo/issues", body: { title: "[deps] {{trigger.body.package}} {{trigger.body.advisory}}", body: "{{steps.triage}}", labels: ["security", "dependencies"] } } },
      ],
    },
  },
];
