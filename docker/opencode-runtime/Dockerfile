# Agent runtime image — one container per workspace, tasks via `docker exec run-task`.
FROM node:20-bookworm-slim

# Base tooling for agents + tini (PID 1) + procps (pkill, used for run cancellation).
# gnupg is baked in at build time (as root) because the runtime container is
# read-only + non-root and cannot install packages itself — agents that sign
# git commits or verify signatures need gpg available.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        git curl ca-certificates gnupg procps tini \
    && rm -rf /var/lib/apt/lists/*

# opencode runtime (optional — run-task falls back to its built-in agent loop
# when the binary is absent or USE_OPENCODE is not set).
RUN npm install -g opencode-ai || echo "opencode install skipped — fallback executor will be used"

# Non-root user `agent` (uid 1000). The node base image ships uid 1000 as
# `node`; rename it so the contract (user agent, uid 1000) holds.
RUN usermod --login agent --home /home/agent --move-home node \
    && groupmod --new-name agent node

# /workspace is the named-volume mount point; pre-create it agent-owned so the
# volume inherits writable permissions on first mount.
RUN mkdir -p /workspace && chown agent:agent /workspace

COPY run-task /usr/local/bin/run-task
RUN chmod 0755 /usr/local/bin/run-task

# Arken MCP bridge: exposes the workspace's Activepieces/delegate tools to
# opencode by relaying MCP over stdio to the gateway proxy (keeps the container
# egress-locked and tool-call events intact).
COPY arken-mcp-bridge.mjs /usr/local/bin/arken-mcp-bridge.mjs
RUN chmod 0755 /usr/local/bin/arken-mcp-bridge.mjs

WORKDIR /workspace
USER agent
ENV HOME=/tmp

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sleep", "infinity"]
