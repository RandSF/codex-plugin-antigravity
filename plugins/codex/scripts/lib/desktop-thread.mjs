import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { connect } from "node:net";
import { isAbsolute } from "node:path";
import { resolveCodexBin } from "./codex.mjs";
import WebSocket from "../vendor/ws/lib/websocket.js";

// Ask the same CLI that runs the turn. Codex resolves its control socket for
// the current user and CODEX_HOME, including any shorter physical socket path.
export function desktopSocket() {
  if (process.env.CODEX_DESKTOP_SOCKET) return process.env.CODEX_DESKTOP_SOCKET;
  if (process.platform === "win32") return null;
  const probe = spawnSync(resolveCodexBin(), ["app-server", "daemon", "version"], {
    encoding: "utf8", timeout: 5000
  });
  if (probe.status !== 0) return null;
  try {
    const { status, socketPath } = JSON.parse(probe.stdout);
    return status === "running" && typeof socketPath === "string" && isAbsolute(socketPath) ? socketPath : null;
  } catch {
    return null;
  }
}

// Requests on this setup connection are sequential. Ignore unrelated
// notifications broadcast by the desktop daemon while waiting for each reply.
async function requestSocket(client, id, method, params, timeoutMs = 15000) {
  let onMessage, onClose, onError, timer;
  try {
    return await new Promise((resolve, reject) => {
      onMessage = (raw) => {
        try {
          const reply = JSON.parse(raw);
          if (reply.id !== id) return;
          if (reply.error) throw new Error(reply.error.message);
          resolve(reply.result);
        } catch (err) {
          reject(err);
        }
      };
      onClose = () => reject(new Error(`Desktop socket closed during ${method}`));
      onError = reject;
      client.on("message", onMessage);
      client.once("close", onClose);
      client.once("error", onError);
      timer = setTimeout(() => reject(new Error(`Desktop request timed out: ${method}`)), timeoutMs);
      client.send(JSON.stringify({ id, method, params }));
    });
  } finally {
    clearTimeout(timer);
    client.off("message", onMessage);
    client.off("close", onClose);
    client.off("error", onError);
  }
}

export async function prepareSharedDesktopThread({ socket, cwd, name, sandbox, model, effort, resumeLast }) {
  if (!isAbsolute(socket)) throw new Error("Desktop socket path must be absolute");
  const client = new WebSocket("ws://localhost/", {
    createConnection: () => connect({ path: socket }),
    handshakeTimeout: 10000
  });
  try {
    await once(client, "open");
    await requestSocket(client, 1, "initialize", {
      clientInfo: { name: "antigravity_codex", version: "1" }
    });
    client.send(JSON.stringify({ method: "initialized" }));
    const settings = { cwd, sandbox, model, approvalPolicy: "never" };
    if (effort) settings.config = { model_reasoning_effort: effort };
    if (resumeLast) {
      const filter = {
        cwd, limit: 1, sortKey: "updated_at", currentAccountOnly: true,
        sourceKinds: ["cli", "vscode", "exec", "appServer"]
      };
      let latest = await requestSocket(client, 2, "thread/list", { ...filter, useStateDbOnly: true });
      // Older rollout files may not have been indexed yet.
      if (!latest.data.length) latest = await requestSocket(client, 6, "thread/list", filter, 60000);
      if (latest.data.length) {
        const threadId = latest.data[0].id;
        const resumed = await requestSocket(client, 3, "thread/resume", {
          ...settings, threadId, excludeTurns: true
        });
        const policyType = {
          "read-only": "readOnly",
          "workspace-write": "workspaceWrite",
          "danger-full-access": "dangerFullAccess"
        }[sandbox];
        if (resumed.sandbox?.type !== policyType || resumed.approvalPolicy !== "never" || (model && resumed.model !== model)) {
          throw new Error("Desktop session did not apply the requested task settings");
        }
        return threadId;
      }
    }
    const { thread } = await requestSocket(client, 4, "thread/start", settings);
    await requestSocket(client, 5, "thread/name/set", { threadId: thread.id, name });
    return thread.id;
  } finally {
    client.close();
  }
}

// A standalone app-server creates a desktop-listable thread in its working
// directory. Naming the empty thread persists it before exec resumes it by ID.
export async function createDesktopThread({ cwd, name, sandbox, model, effort }) {
  const child = spawn(resolveCodexBin(), ["app-server"], {
    cwd,
    stdio: ["pipe", "pipe", "ignore"]
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let sequence = 0;
  async function request(method, params) {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error(`app-server closed during ${method}`);
      const reply = JSON.parse(value);
      if (reply.id !== id) continue;
      if (reply.error) throw new Error(reply.error.message);
      return reply.result;
    }
  }

  const timer = setTimeout(() => child.kill(), 15000);
  child.stdin.on("error", () => child.kill());
  try {
    await once(child, "spawn");
    await request("initialize", {
      clientInfo: { name: "antigravity_codex", version: "1" }
    });
    child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
    const settings = { sandbox, model };
    if (effort) settings.config = { model_reasoning_effort: effort };
    const { thread } = await request("thread/start", settings);
    await request("thread/name/set", { threadId: thread.id, name });
    return thread.id;
  } finally {
    child.stdin.end();
    await closed;
    clearTimeout(timer);
  }
}
