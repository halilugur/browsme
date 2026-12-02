import { t as tl } from "./i18n.js";

export type NativeSetupProblem = "forbidden" | "missing";

/** Classify a native-messaging error into something the user can fix. */
export function classifyNativeError(lastError: string | undefined): NativeSetupProblem | null {
  if (!lastError) return null;
  const lower = lastError.toLowerCase();
  if (lower.includes("forbidden")) return "forbidden";
  if (lower.includes("not found")) return "missing";
  return null;
}

/**
 * Shell commands that fix the problem for *this* installation: Web Store and
 * unpacked builds have different extension IDs, and the native host only
 * accepts the IDs listed in its manifest (allowed_origins).
 */
export function nativeSetupCommands(problem: NativeSetupProblem, extensionId: string): string[] {
  const register = `node bridge/dist/installNativeHost.js --extension-id ${extensionId}`;
  if (problem === "forbidden") return [register];
  return [
    "git clone https://github.com/halilugur/browsme.git && cd browsme",
    "npm install && npm run build -w @browsme/shared && npm run build -w @browsme/bridge",
    register
  ];
}

/** A small card explaining the problem with a copyable, ID-specific command. */
export function renderNativeSetupCard(lastError: string | undefined): HTMLElement | null {
  const problem = classifyNativeError(lastError);
  const extensionId = chrome.runtime?.id;
  if (!problem || !extensionId) return null;
  const commands = nativeSetupCommands(problem, extensionId).join("\n");

  const card = document.createElement("div");
  card.className = "native-setup";
  card.setAttribute(
    "style",
    "display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--err);border-radius:8px;background:rgba(255,77,109,0.08);font-size:12px;"
  );
  const title = document.createElement("strong");
  title.textContent =
    problem === "forbidden"
      ? tl("The native host does not allow this extension ID yet")
      : tl("The Browsme native host is not installed");
  const desc = document.createElement("span");
  desc.textContent =
    problem === "forbidden"
      ? tl("Register this installation (ID {id}) once from your browsme folder, then click Ping Native Host:", { id: extensionId })
      : tl("Install the local bridge once (Node.js 20+), then click Ping Native Host:");
  const pre = document.createElement("pre");
  pre.textContent = commands;
  pre.setAttribute(
    "style",
    "margin:0;padding:8px;border-radius:6px;background:rgba(0,0,0,0.35);font:11.5px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-all;user-select:all;"
  );
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = tl("Copy");
  copy.setAttribute("style", "align-self:flex-start;");
  copy.addEventListener("click", () => {
    void navigator.clipboard.writeText(commands);
    copy.textContent = tl("Copied");
    setTimeout(() => (copy.textContent = tl("Copy")), 1500);
  });
  card.append(title, desc, pre, copy);
  return card;
}
