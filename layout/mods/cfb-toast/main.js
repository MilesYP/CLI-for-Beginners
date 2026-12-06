// Custom notification mod for CLI for Beginners:
// - Agent notifications (done / blocked / error) are filtered against stale/duplicate
//   re-triggers and forwarded to macOS Notification Center via per-AI wrapper apps
//   (left: AI icon, right: Space color badge, title: Space name, body: ┗▸ Session + status).
// - Regular in-app feedback toasts (copy confirmations, errors, machine login)
//   render as normal in-window cards.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  props,
  closeOverlay,
  run,
  theme,
  agents,
  terminals,
  spaces,
  panes,
  focused,
  window,
  settings,
  shared,
  exec,
  appHome,
  playSound,
  checking,
} from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const AVATAR_COLORS = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};
const SEEN_KEY = "cfb-toast.seen.v1";
const STALE_MS = 90_000;
const DEBOUNCE_MS = 5_000;
const AGENT_ACTIONS = new Set(["agent.focus", "pane.focus", "terminal.peek"]);

const cleanTitle = (s) =>
  (s ?? "")
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "")
    .replace(/^\[ [!.] \] /, "")
    .trim();

function loadSeen() {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function saveSeen(map) {
  try {
    const now = Date.now();
    const pruned = {};
    for (const [k, v] of Object.entries(map)) {
      if (v && typeof v.at === "number" && now - v.at < 7 * 86400_000) pruned[k] = v;
    }
    localStorage.setItem(SEEN_KEY, JSON.stringify(pruned));
  } catch {}
}

function resolveTerminalId(p) {
  const act = p?.action;
  if (!act || !AGENT_ACTIONS.has(act.name)) return null;
  if (typeof act.args?.terminal === "string" && act.args.terminal) return act.args.terminal;
  if (typeof act.args?.pane === "string" && act.args.pane) {
    const pane = panes().find((x) => x.pane === act.args.pane);
    if (pane?.terminal) return pane.terminal;
  }
  return null;
}

function classifyStatus(p, agent, term) {
  const titleLower = String(p?.title ?? "").toLowerCase();
  const bodyLower = String(p?.body ?? "").toLowerCase();
  const level = p?.level;
  if (
    level === "error" ||
    term?.status === "error" ||
    /\berror\b|failed|exited/.test(titleLower)
  ) {
    return "error";
  }
  if (
    agent?.status === "blocked" ||
    term?.status === "blocked" ||
    level === "warning" ||
    /needs you|need|blocked|waiting|permission|input|confirm/.test(titleLower) ||
    /needs you|waiting for/.test(bodyLower)
  ) {
    return "blocked";
  }
  if (
    agent?.status === "done" ||
    term?.status === "done" ||
    level === "success" ||
    /finished|done|completed/.test(titleLower)
  ) {
    return "done";
  }
  return agent?.status ?? term?.status ?? "info";
}

function resolveAiKey(agent, term) {
  const raw = String(agent?.program?.key ?? term?.program?.key ?? agent?.app ?? term?.agent ?? "").toLowerCase();
  if (raw.includes("claude")) return "claude";
  if (raw.includes("codex")) return "codex";
  if (raw.includes("antigravity") || raw === "agy") return "antigravity";
  return raw;
}

function resolveSessionName(termId, agent, term, allSpaces, allPanes) {
  const tab = allSpaces.flatMap((s) => s.tabs).find((t) => t.id === agent?.tab);
  const pane =
    allPanes.find((x) => x.terminal === termId) ??
    (tab ? allPanes.find((x) => x.tab === tab.id && x.terminal) : null);
  const progName = agent?.program?.name ?? pane?.program?.name ?? term?.program?.name ?? "";
  const live = cleanTitle(pane?.title || agent?.title || "");
  const isPath = /^[~/]|^[A-Za-z]:\\/.test((pane?.title || agent?.title || "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling =
    live &&
    live !== termId &&
    live !== progName &&
    !isPath &&
    !live.includes("@") &&
    live.toLowerCase() !== (agent?.program?.key ?? "");

  let raw = "";
  if (tab) {
    raw = (!tab.named || tab.name === progName) && telling ? live : tab.name;
  } else {
    raw = telling ? live : (term?.name || term?.template || "");
  }

  if (!raw || raw === "Antigravity" || raw === progName) {
    const agyTitles = shared("herdr.agy-titles") ?? {};
    const sp = allSpaces.find((s) => s.id === agent?.space);
    const cwd = pane?.cwd || term?.cwd || sp?.folder || "";
    const fallback = agyTitles.by_term?.[termId] || (cwd && agyTitles.by_cwd?.[cwd]) || "";
    if (fallback && fallback !== "Antigravity") raw = fallback;
  }

  return raw || progName || termId;
}

function resolveSpaceInfo(agent, term, allSpaces, t) {
  const sp = allSpaces.find((s) => s.id === agent?.space) ?? null;
  let name = agent?.space_name || sp?.name || "";
  if (!name) {
    const cwd = term?.cwd || "";
    if (cwd) {
      const parts = cwd.replace(/\/+$/, "").split("/");
      name = parts[parts.length - 1] || "";
    }
  }
  if (!name) name = "Herdr";

  const colorKey = (shared("space.colors") ?? {})[sp?.id ?? agent?.space ?? ""] ?? "ansi6";
  const color = colorKey.startsWith("#") ? colorKey : (AVATAR_COLORS[colorKey] ?? t[colorKey] ?? "#5b8def");

  // Match cfb-sidebar avatar letter rule: skip leading '/', '~', spaces
  const cleaned = name.replace(/^[\s/~]+/, "");
  const first = [...cleaned][0] ?? "H";
  const mark = /^[a-z]$/.test(first) ? first.toUpperCase() : first;

  return { name, color, mark };
}

function formatStatusMessage(status, aiName, p, spaceName, sessionName) {
  const label =
    status === "blocked"
      ? "⚠️ 需要你確認／回覆"
      : status === "error"
        ? "❌ 執行發生錯誤"
        : status === "done"
          ? "✅ 已完成回覆，等你檢視"
          : (p?.title || "有新通知");

  const body = String(p?.body ?? "").trim().split("\n")[0].trim();
  const redundant =
    !body ||
    body === spaceName ||
    body === sessionName ||
    body === `${spaceName} / ${sessionName}` ||
    body === `${spaceName} · ${sessionName}` ||
    body.toLowerCase() === `${aiName.toLowerCase()} finished` ||
    body.toLowerCase() === `${aiName.toLowerCase()} needs you`;

  return redundant ? label : `${label} · ${body}`;
}

function shouldSuppress(termId, status, agent, term, now) {
  // 1. User is actively looking at this terminal right now
  const win = window();
  const foc = focused();
  if (win?.active && win?.visible && foc?.terminal === termId) {
    return true;
  }

  // 2. Agent is already idle in Herdr when a stale "done" toast fires
  if (status === "done" && agent?.status === "idle") {
    return true;
  }

  // 3. Stale state change (e.g., old session re-emitting status on reconnect/redraw)
  const since = typeof agent?.since === "number" ? agent.since : null;
  if (since !== null && now - since > STALE_MS) {
    return true;
  }

  // 4. Deduplicate against previously delivered notification for the same state/turn
  const seen = loadSeen();
  const prev = seen[termId];
  const turn = typeof term?.turn === "number" ? term.turn : null;
  if (prev) {
    if (prev.status === status && now - prev.at < DEBOUNCE_MS) return true;
    if (since !== null && prev.status === status && prev.since === since) return true;
    if (turn !== null && prev.status === status && prev.turn === turn && now - prev.at < 12 * 3600_000) {
      return true;
    }
  }

  return false;
}

function recordDelivered(termId, status, agent, term, now) {
  const seen = loadSeen();
  seen[termId] = {
    status,
    since: typeof agent?.since === "number" ? agent.since : null,
    turn: typeof term?.turn === "number" ? term.turn : null,
    at: now,
  };
  saveSeen(seen);
}

export default class CfbToast extends View {
  init(_props, cx) {
    this.isMacAgentToast = false;
    this.copied = false;
    if (checking()) return;

    const p = props() ?? {};
    const termId = resolveTerminalId(p);
    if (!termId || window()?.platform !== "macos") return;

    this.isMacAgentToast = true;
    const allAgents = agents();
    const allTerms = terminals();
    const allSpaces = spaces();
    const allPanes = panes();
    const agent = allAgents.find((a) => a.address === termId) ?? null;
    const term = allTerms.find((t) => t.address === termId) ?? null;
    const status = classifyStatus(p, agent, term);
    const now = Date.now();

    if (shouldSuppress(termId, status, agent, term, now)) {
      if (p.overlay) closeOverlay(p.overlay);
      return;
    }

    recordDelivered(termId, status, agent, term, now);

    const builtinSoundOn = settings()?.sounds?.enabled !== false;
    if (!builtinSoundOn) {
      if (status === "blocked" || status === "error") playSound("blocked");
      else if (status === "done") playSound("done");
    }

    const space = resolveSpaceInfo(agent, term, allSpaces, theme());
    const sessionName = resolveSessionName(termId, agent, term, allSpaces, allPanes);
    const aiKey = resolveAiKey(agent, term);
    const aiName = agent?.program?.name ?? term?.program?.name ?? agent?.app ?? "";
    const statusMsg = formatStatusMessage(status, aiName, p, space.name, sessionName);
    const iconRel = p.icon || agent?.program?.icon || term?.program?.icon || "";
    const iconAbs = iconRel
      ? (iconRel.startsWith("/") ? iconRel : `${appHome()}/${iconRel}`)
      : "";
    const focusCmd = agent ? "agent.focus" : (p.action?.name || "terminal.peek");
    const script = `${appHome()}/mods/cfb-toast/send-notify.sh`;

    exec("sh", [
      script,
      space.name,
      sessionName,
      statusMsg,
      aiKey,
      aiName,
      `herdr-${termId}`,
      iconAbs,
      space.color,
      space.mark,
      focusCmd,
      termId,
    ]).catch(() => {});

    if (p.overlay) closeOverlay(p.overlay);
  }

  render(cx) {
    if (this.isMacAgentToast) return div().size(0);

    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) =>
      p.fitHeight
        ? div().child(value)
        : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);

    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(
        p.icon
          ? image(p.icon).w(18).h(18).flex_none()
          : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]),
      )
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(
            text(login ? `${login[1]} needs a login: run` : p.title ?? "")
              .font_semibold()
              .text_size(13)
              .text_color(t.foreground),
          )
          .when(!login && Boolean(p.body), (el) =>
            el.child(text(p.body).text_size(12).text_color(t.muted)),
          )
          .when(Boolean(login), (el) =>
            el.child(
              h_flex()
                .gap(8)
                .items_center()
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .tooltip(command)
                    .text_size(12)
                    .text_color(t.muted)
                    .child(command),
                )
                .child(
                  div()
                    .id("toast-login-copy")
                    .flex_none()
                    .px(6)
                    .py(3)
                    .rounded(4)
                    .bg(t.raised)
                    .text_size(12)
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      cx.write_to_clipboard(command);
                      this.copied = true;
                      cx.notify();
                    })
                    .child(this.copied ? "Copied" : "Copy"),
                ),
            ),
          ),
      );
  }
}
