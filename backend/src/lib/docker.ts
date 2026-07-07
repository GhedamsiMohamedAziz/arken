import Docker from "dockerode";
import { PassThrough } from "stream";
import { config } from "../config";
import { logger } from "../logger";

/**
 * All Docker access goes through dockerode. Never shell out to `docker ...`
 * — string-built commands are banned.
 *
 * Endpoint selection (see ARCHITECTURE.md §H — docker.sock mitigation):
 *   - DOCKER_HOST unset (default): local /var/run/docker.sock, unchanged dev
 *     behavior.
 *   - DOCKER_HOST=tcp://host:port: a docker-socket-proxy (least-privilege
 *     filtered API) — start it with `docker compose --profile hardened up`.
 *   - DOCKER_HOST=unix:///path: an alternate socket path.
 */
function buildDockerClient(): Docker {
  const dockerHost = config.DOCKER_HOST;
  if (!dockerHost) return new Docker();

  if (dockerHost.startsWith("unix://")) {
    return new Docker({ socketPath: dockerHost.slice("unix://".length) });
  }

  const url = new URL(dockerHost);
  const protocol = url.protocol === "https:" ? "https" : "http"; // tcp:// → http
  const port = url.port ? Number(url.port) : 2375;
  logger.info(
    { host: url.hostname, port, protocol },
    "docker client using DOCKER_HOST endpoint"
  );
  return new Docker({ protocol, host: url.hostname, port });
}

export const docker = buildDockerClient();

const GiB = 1024 * 1024 * 1024;

export const containerNameFor = (tenantId: string, workspaceId: string) =>
  `ws-${tenantId}-${workspaceId}`;
export const volumeNameFor = (workspaceId: string) => `wsvol-${workspaceId}`;

function isStatus(err: unknown, ...codes: number[]): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "statusCode" in err &&
    codes.includes((err as { statusCode: number }).statusCode)
  );
}

let networkReady = false;

/** Dedicated bridge network with inter-container communication disabled. */
export async function ensureNetwork(): Promise<void> {
  if (networkReady) return;
  try {
    await docker.getNetwork(config.DOCKER_NETWORK).inspect();
  } catch (err) {
    if (!isStatus(err, 404)) throw err;
    await docker.createNetwork({
      Name: config.DOCKER_NETWORK,
      Driver: "bridge",
      Options: { "com.docker.network.bridge.enable_icc": "false" },
    });
    logger.info({ network: config.DOCKER_NETWORK }, "created agents network");
  }
  networkReady = true;
}

/* ---------- Egress lockdown (§security: no direct external calls) ---------- */

let lockdownReady = false;

/**
 * Internal network (no route to the outside world) + a socat side-container
 * bridging ONLY the gateway port to the host. Workspace containers on this
 * network can reach `http://<EGRESS_PROXY_NAME>:4001` (LLM gateway + MCP
 * proxy) and nothing else — every external action must go through MCP.
 * Workspace containers expose no listeners, so peer reachability inside the
 * network carries no attack surface.
 */
export async function ensureEgressLockdown(): Promise<void> {
  if (lockdownReady) return;

  try {
    await docker.getNetwork(config.DOCKER_INTERNAL_NETWORK).inspect();
  } catch (err) {
    if (!isStatus(err, 404)) throw err;
    await docker.createNetwork({
      Name: config.DOCKER_INTERNAL_NETWORK,
      Driver: "bridge",
      Internal: true,
    });
    logger.info({ network: config.DOCKER_INTERNAL_NETWORK }, "created internal agents network");
  }

  const state = await getContainerStateByName(config.EGRESS_PROXY_NAME);
  if (!state.exists) {
    await ensureImage("alpine/socat:latest");
    const proxy = await docker.createContainer({
      name: config.EGRESS_PROXY_NAME,
      Image: "alpine/socat:latest",
      Cmd: [
        `tcp-listen:${config.LLM_GATEWAY_PORT},fork,reuseaddr`,
        `tcp:host.docker.internal:${config.LLM_GATEWAY_PORT}`,
      ],
      Labels: { "platform.role": "egress-proxy" },
      HostConfig: {
        RestartPolicy: { Name: "always" },
        ExtraHosts: ["host.docker.internal:host-gateway"],
        Memory: 64 * 1024 * 1024,
        NanoCpus: 250_000_000,
      },
    });
    await proxy.start();
    await docker
      .getNetwork(config.DOCKER_INTERNAL_NETWORK)
      .connect({ Container: proxy.id });
    logger.info({ proxy: config.EGRESS_PROXY_NAME }, "egress proxy started");
  } else if (!state.running) {
    await startContainer(state.id as string);
  }

  lockdownReady = true;
}

async function getContainerStateByName(
  name: string
): Promise<{ exists: boolean; running: boolean; id?: string }> {
  const list = await docker.listContainers({ all: true, filters: { name: [name] } });
  const match = list.find((c) => c.Names.some((n) => n === `/${name}`));
  if (!match) return { exists: false, running: false };
  return { exists: true, running: match.State === "running", id: match.Id };
}

async function ensureImage(image: string): Promise<void> {
  const images = await docker.listImages({ filters: { reference: [image] } });
  if (images.length > 0) return;
  logger.info({ image }, "pulling image");
  await new Promise<void>((resolve, reject) => {
    docker.pull(image, (err: Error | null, stream: NodeJS.ReadableStream) => {
      if (err) return reject(err);
      docker.modem.followProgress(stream, (doneErr: Error | null) =>
        doneErr ? reject(doneErr) : resolve()
      );
    });
  });
}

/** The gateway base URL as seen from inside a given container's network. */
export async function gatewayUrlFor(containerId: string): Promise<string> {
  try {
    const info = await docker.getContainer(containerId).inspect();
    if (info.NetworkSettings.Networks?.[config.DOCKER_INTERNAL_NETWORK]) {
      return `http://${config.EGRESS_PROXY_NAME}:${config.LLM_GATEWAY_PORT}`;
    }
  } catch {
    // Fall back to the host gateway below.
  }
  return config.LLM_GATEWAY_URL;
}

export interface WorkspaceContainerRef {
  containerId: string;
  volumeName: string;
}

export async function createWorkspaceContainer(opts: {
  tenantId: string;
  workspaceId: string;
  userId: string;
}): Promise<WorkspaceContainerRef> {
  const lockdown = config.WORKSPACE_EGRESS_LOCKDOWN;
  if (lockdown) await ensureEgressLockdown();
  else await ensureNetwork();

  const volume = volumeNameFor(opts.workspaceId);
  const labels = {
    "platform.tenantId": opts.tenantId,
    "platform.workspaceId": opts.workspaceId,
  };

  await docker.createVolume({ Name: volume, Labels: labels });

  const container = await docker.createContainer({
    name: containerNameFor(opts.tenantId, opts.workspaceId),
    Image: config.RUNTIME_IMAGE,
    Labels: labels,
    Env: [
      `TENANT_ID=${opts.tenantId}`,
      `WORKSPACE_ID=${opts.workspaceId}`,
      `USER_ID=${opts.userId}`,
      // Rootfs is read-only; give tools a writable HOME on the tmpfs.
      "HOME=/tmp",
      ...(config.AGENT_USE_OPENCODE ? ["USE_OPENCODE=1"] : []),
    ],
    User: "1000:1000",
    WorkingDir: "/workspace",
    HostConfig: {
      Mounts: [{ Type: "volume", Source: volume, Target: "/workspace" }],
      ReadonlyRootfs: true,
      Tmpfs: { "/tmp": "rw,size=256m" },
      Memory: config.WORKSPACE_MEMORY_GIB * GiB,
      MemorySwap: config.WORKSPACE_MEMORY_GIB * GiB,
      NanoCpus: 1_000_000_000,
      PidsLimit: config.WORKSPACE_PIDS_LIMIT,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
      NetworkMode: lockdown ? config.DOCKER_INTERNAL_NETWORK : config.DOCKER_NETWORK,
      RestartPolicy: { Name: "no" },
      ExtraHosts: ["host.docker.internal:host-gateway"],
    },
  });

  await container.start();
  return { containerId: container.id, volumeName: volume };
}

export async function startContainer(containerId: string): Promise<void> {
  try {
    await docker.getContainer(containerId).start();
  } catch (err) {
    if (!isStatus(err, 304)) throw err; // 304 = already started
  }
}

export async function stopContainer(containerId: string): Promise<void> {
  try {
    await docker.getContainer(containerId).stop({ t: 10 });
  } catch (err) {
    if (!isStatus(err, 304, 404)) throw err; // already stopped / gone
  }
}

export async function removeContainer(containerId: string): Promise<void> {
  try {
    await docker.getContainer(containerId).remove({ force: true });
  } catch (err) {
    if (!isStatus(err, 404)) throw err;
  }
}

export async function removeVolume(volumeName: string): Promise<void> {
  try {
    await docker.getVolume(volumeName).remove();
  } catch (err) {
    if (!isStatus(err, 404)) throw err;
  }
}

export interface ContainerState {
  exists: boolean;
  running: boolean;
  status?: string;
  startedAt?: string;
}

export async function getContainerState(containerId: string): Promise<ContainerState> {
  try {
    const info = await docker.getContainer(containerId).inspect();
    return {
      exists: true,
      running: info.State.Running,
      status: info.State.Status,
      startedAt: info.State.StartedAt,
    };
  } catch (err) {
    if (isStatus(err, 404)) return { exists: false, running: false };
    throw err;
  }
}

export async function listPlatformContainers(): Promise<Docker.ContainerInfo[]> {
  return docker.listContainers({
    all: true,
    filters: { label: ["platform.workspaceId"] },
  });
}

export async function pingDocker(): Promise<void> {
  await docker.ping();
}

/* ---------- Task execution ---------- */

export interface ExecTaskResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const MAX_CAPTURE = 1_000_000; // 1 MB per stream, keep the tail

/**
 * Runs `run-task --run <runId>` inside the container, writing the task JSON
 * to stdin and demuxing stdout/stderr. stderr lines are forwarded to onLog
 * as they arrive. The timeout kills the exec'd process tree via pkill.
 */
export async function execTask(
  containerId: string,
  taskJson: string,
  opts: { runId: string; timeoutMs: number; onLog?: (line: string) => void }
): Promise<ExecTaskResult> {
  const container = docker.getContainer(containerId);
  const exec = await container.exec({
    Cmd: ["run-task", "--run", opts.runId],
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
  });

  const stream = await exec.start({ hijack: true, stdin: true });

  let stdout = "";
  let stderr = "";
  let lineBuf = "";

  const outCollector = new PassThrough();
  outCollector.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
    if (stdout.length > MAX_CAPTURE) stdout = stdout.slice(-MAX_CAPTURE);
  });

  const errCollector = new PassThrough();
  errCollector.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    stderr += text;
    if (stderr.length > MAX_CAPTURE) stderr = stderr.slice(-MAX_CAPTURE);
    lineBuf += text;
    let idx: number;
    while ((idx = lineBuf.indexOf("\n")) >= 0) {
      const line = lineBuf.slice(0, idx).trimEnd();
      lineBuf = lineBuf.slice(idx + 1);
      if (line) opts.onLog?.(line);
    }
  });

  docker.modem.demuxStream(stream, outCollector, errCollector);

  // run-task reads exactly one JSON line — no EOF needed, but half-close anyway.
  stream.write(taskJson + "\n");
  try {
    stream.end();
  } catch {
    // Some transports reject half-close; run-task only needs the first line.
  }

  let timedOut = false;
  const finished = new Promise<void>((resolve) => {
    stream.on("end", resolve);
    stream.on("close", resolve);
    stream.on("error", () => resolve());
  });

  const timer = setTimeout(() => {
    timedOut = true;
    void killExec(containerId, opts.runId).catch((err) =>
      logger.warn({ err, runId: opts.runId }, "failed to kill timed-out exec")
    );
    setTimeout(() => stream.destroy(), 5_000).unref();
  }, opts.timeoutMs);

  await finished;
  clearTimeout(timer);
  if (lineBuf.trim()) opts.onLog?.(lineBuf.trimEnd());

  // The stream can end slightly before the exec is reaped — poll for the code.
  let exitCode: number | null = null;
  for (let i = 0; i < 40; i++) {
    const info = await exec.inspect();
    if (!info.Running) {
      exitCode = info.ExitCode;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return { exitCode, stdout, stderr, timedOut };
}

/** Kills a specific run's process tree inside the container. */
export async function killExec(containerId: string, runId: string): Promise<void> {
  const container = docker.getContainer(containerId);
  const exec = await container.exec({
    Cmd: ["pkill", "-9", "-f", `run-task --run ${runId}`],
    AttachStdout: false,
    AttachStderr: false,
  });
  await exec.start({ Detach: true });
}
