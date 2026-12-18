// Usage limits across every model, at the bottom of the sidebar (main-projects
// layout, block "usage", between the project list and the footer). One row per
// service with limits: its name, plan, when its fullest limit resets, a dot and
// that limit's used %; a click shows every limit as a bar. A click on a limit makes
// it the row's headline and puts it first (shared "over9k.usageHeadline"), until it's
// clicked again. Claude billed by use has no limits: its row has a cost instead,
// and tabs for the period it covers, with a chart by day and model. Local models have
// no limits, so they aren't here.
// Where the numbers come from (this computer):
//   Claude       ~/.cache/over9k/usage/claude.json, saved by Over9k's optional status
//                line (or the usage cache that install-agents.sh adds), the only thing
//                Claude Code gives its limits to; plan
//                from ~/.claude.json's oauthAccount.planDisplayName. Billed by use
//                (Bedrock, Vertex, Foundry, an API key: no plan limits; claude.json says
//                which) the row shows cost: api-cost.py next to this file, from the
//                transcripts. Run on each machine, so one billed by use gets its own row.
//   Gemini       ~/.cache/over9k/usage/antigravity.json, written by
//                Antigravity's (over9k/antigravity/agy-statusline.sh, optional: README):
//                gemini-* and 3p-* (Claude and GPT) buckets, and the plan.
//   Codex        the last rate_limits in its newest session file.
// Each is as fresh as that program's last run; a limit whose reset time has
// passed shows 0%. Limits belong to the account, not the computer: Gemini's come
// from whichever connected computer saved them last (REMOTE), when it's the same
// plan; Claude's are the furthest on of every reading of the same account
// (accountUuid in ~/.claude.json), as a computer's sessions each save their own (further()). Over9k's Options › Usage (shared "sidebar.options": usage,
// usageClaude, usageCodex, usageGemini) hides the section or a service.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, exec, home, appHome, run, shared, setShared, layout, notify, readTextFile, machines } from "herdr";

const BLOCK = "usage";
const CREDIT = "claude-credit";
const CREDIT_VISIBLE = "over9k.creditVisible";
// Is this copy the Over9k layout's (its "usage" block above the footer)? Else it
// is the mod on its own, docked at the bottom: one line across the window.
function inLayout() {
  const find = (n) => n && (n.id === BLOCK && n.content?.mod === "cfb-usage" ? n : (n.children ?? []).map(find).find(Boolean));
  return Boolean(find(layout()));
}
function sidebarNarrow() {
  const find = (n) => n && (n.id === "sidebar" ? n : (n.children ?? []).map(find).find(Boolean));
  return (find(layout())?.size?.px ?? Infinity) < 160;
}
const ROW = 28, COMPACT_ROW = 22, LIMIT = 20, TABS = 26, GRAPH = 72;

// The last rate_limits of each of the 20 newest sessions, a JSON line each. Not just the
// newest: a session opened after the limit ran out has no reply, hence no reading, and
// Codex would drop out of the list until it reset (when its time left matters most).
const CODEX = `ls -t "$HOME"/.codex/sessions/*/*/*/*.jsonl 2>/dev/null | head -n 20 | while IFS= read -r f; do
grep -o '"rate_limits":{.*' "$f" | tail -n 1 | sed 's/^"rate_limits"://' | jq -c '{plan: .plan_type, primary, secondary}' 2>/dev/null
done`;
const CLAUDE_PLAN = `jq -r '.oauthAccount.planDisplayName // .oauthAccount.seatTier // .oauthAccount.organizationType // empty' "$HOME/.claude.json" 2>/dev/null`;
const CLAUDE_EXTRA = `jq -r '.oauthAccount.hasExtraUsageEnabled // false' "$HOME/.claude.json" 2>/dev/null`;
const ACCOUNT = `grep -o '"accountUuid": *"[^"]*"' "$HOME/.claude.json" 2>/dev/null | head -n 1 | sed 's/.*"\\([^"]*\\)"$/\\1/'`;
// Another computer's saved limits and Claude account, a line each (empty when missing).
const REMOTE = `u="$HOME/.cache/over9k/usage"; tr -d '\\n' 2>/dev/null < "$u/claude.json"; echo; tr -d '\\n' 2>/dev/null < "$u/antigravity.json"; echo; ${ACCOUNT}`;

// Of two readings of one limit, the one further on: the later window, or in the
// same window (resets within a minute) the one with more used. Sessions each save
// the limits of their own last reply, so the newest file isn't the newest reading.
function further(a, b) {
  if (!a || !b) return a ?? b ?? null;
  const ra = a.resets_at ?? 0, rb = b.resets_at ?? 0;
  if (Math.abs(ra - rb) > 60) return ra > rb ? a : b;
  return (b.used_percentage ?? 0) > (a.used_percentage ?? 0) ? b : a;
}

// Codex's readings, newest session first, as one: each window the furthest on
// (further() reads used_percentage, Codex writes used_percent), the plan the newest.
function codexReading(stdout) {
  const all = (stdout || "").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((x) => x && (x.primary || x.secondary));
  if (!all.length) return null;
  const pick = (key) => all.map((x) => x[key] && { ...x[key], used_percentage: x[key].used_percent }).reduce(further, null);
  return { plan: all.find((x) => x.plan)?.plan ?? null, primary: pick("primary"), secondary: pick("secondary") };
}

// Seconds as "3h 54m", "6d 23h", "12m".
function left(s) {
  s = Math.max(0, Math.round(s));
  return s < 3600 ? `${Math.max(1, Math.floor(s / 60))}m` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}
// A window's length in words: 300 minutes is "5 hours", 10080 "7 days".
function windowName(min) {
  if (!min) return "Limit";
  return min % 1440 === 0 ? `${min / 1440}d` : min % 60 === 0 ? `${min / 60}h` : `${min}m`;
}
// "Google AI Ultra" is "Ultra"; "Claude Max" is "Max".
const money = (n) => `$${(n ?? 0).toFixed(2)}`;
const SPEND_TIP = "Estimated from tokens at list prices, not your bill";
// The tabs of a row billed by use: what its chart and headline cover.
const PERIODS = [{ label: "30 days", days: 30, tab: "30d" }, { label: "2 weeks", days: 14, tab: "2w" },
  { label: "1 week", days: 7, tab: "1w" }, { label: "1 day", days: 1, tab: "1d" }];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayName = (day) => { const [, m, d] = day.split("-"); return `${MONTHS[m - 1]} ${Number(d)}`; };
const planName = (p) => (p ?? "").replace(/_/g, " ").replace(/^(google ai|claude|chatgpt)\s+/i, "").replace(/^\w/, (c) => c.toUpperCase()) || null;

// A computer's Claude billed by use (m: a machine, or null for this one), or null if it isn't.
async function apiRow(m, credit = false) {
  const script = await readTextFile(`${appHome().replace(/\\/g, "/")}/mods/cfb-usage/api-cost.py`).catch(() => null);
  if (!script) return null;
  const options = m ? { on: m } : {};
  const args = credit ? ["-c", script, "--credit"] : ["-c", script];
  const r = await exec("python3", args, options).catch(() => null) ?? await exec("python", args, options).catch(() => null);
  try {
    const { plan, days, balance, since_label: sinceLabel, spent_since: spentSince } = JSON.parse(r.stdout);
    return credit
      ? { key: CREDIT, service: "claude", name: "Credit", plan, where: m, days, defaultTab: "1 week", balance, sinceLabel, spentSince }
      : { key: m ? `claude:${m}` : "claude", service: "claude", name: "Claude", plan, where: m, days };
  } catch { return null; }
}

// The cost of the last n days, in all and by model (most first).
function spendIn(days, n) {
  const by = {};
  for (const d of days.slice(-n)) for (const [name, cost] of Object.entries(d.models)) by[name] = (by[name] ?? 0) + cost;
  const models = Object.entries(by).map(([name, cost]) => ({ name, cost })).sort((a, b) => b.cost - a.cost);
  return { total: models.reduce((a, x) => a + x.cost, 0), models };
}

async function readJson(path) {
  const r = await exec("cat", [path]).catch(() => null);
  try { return r?.code === 0 ? JSON.parse(r.stdout) : null; } catch { return null; }
}

export default class Usage extends View {
  init(_props, cx) {
    this.services = [];
    this.local = [];
    this.machineRows = {};
    this.remote = {}; // machine -> { claude, agy, account }: its saved limits
    this.fetching = new Set();
    this.open = new Set(shared("over9k.usageOpen") ?? []);
    this.picked = shared("over9k.usageHeadline") ?? {};
    this.height = 0;
    cx.spawn(async (cx) => {
      for (;;) {
        await this.load(cx);
        cx.notify();
        await cx.sleep(30000);
      }
    });
  }

  async load(cx) {
    const dir = `${home()}/.cache/over9k/usage`;
    const claude = await readJson(`${dir}/claude.json`);
    const api = claude?.api || claude?.bedrock ? await apiRow(null) : null;
    const plan = api ? null : (await exec("sh", ["-c", CLAUDE_PLAN]).catch(() => null))?.stdout.trim();
    const extra = api ? false : (await exec("sh", ["-c", CLAUDE_EXTRA]).catch(() => null))?.stdout.trim() === "true";
    const credit = extra ? await apiRow(null, true) : null;
    const account = (await exec("sh", ["-c", ACCOUNT]).catch(() => null))?.stdout.trim() || null;
    const codex = await exec("sh", ["-c", CODEX]).then((r) => codexReading(r.stdout)).catch(() => null);
    const agy = await readJson(`${dir}/antigravity.json`);
    this.mine = { claude, api, plan, credit, account, codex, agy };
    this.build();
    this.loadMachines(cx);
  }

  // The newest of this computer's saved limits and the connected computers' that
  // count as the same (same(file)): limits are the account's, saved where it last ran.
  newest(file, key, same) {
    return Object.values(this.remote).map((r) => r[key]).filter((x) => x && same(x))
      .reduce((a, b) => ((b.at ?? 0) > (a?.at ?? 0) ? b : a), file);
  }

  // This computer's rows, from what load() and loadMachines() read.
  build() {
    if (!this.mine) return;
    const now = Date.now() / 1000;
    const out = [];
    // A limit: label, used % (0 once it has reset), seconds to its reset.
    const limit = (label, used, resetsAt) => resetsAt && resetsAt <= now ? { label, used: 0, left: null } : { label, used: Math.max(0, Math.min(100, used ?? 0)), left: resetsAt ? resetsAt - now : null };

    const { api, plan, credit, account, codex } = this.mine;
    if (api) out.push(api);
    else {
      const sub = (x) => !x.api && !x.bedrock && (x.five_hour || x.seven_day);
      const mine = this.mine.claude && sub(this.mine.claude) ? this.mine.claude : null;
      // Every reading of this account's limits: this computer's and the connected computers'.
      const seen = [mine, ...(account ? Object.values(this.remote).map((r) => r.claude).filter((x) => x && sub(x) && x.account === account) : [])].filter(Boolean);
      const five = seen.map((x) => x.five_hour).reduce(further, null), seven = seen.map((x) => x.seven_day).reduce(further, null);
      if (five || seven) out.push({ key: "claude", name: "Claude", plan: planName(plan), limits: [
        five && limit("5h", five.used_percentage, five.resets_at),
        seven && limit("7d", seven.used_percentage, seven.resets_at),
      ].filter(Boolean) });
      if (credit) out.push(credit);
    }
    if (codex) {
      out.push({ key: "codex", name: "Codex", plan: planName(codex.plan), limits: [codex.primary, codex.secondary].filter(Boolean)
        .map((w) => limit(windowName(w.window_minutes), w.used_percent, w.resets_at)) });
    }
    const agy = this.newest(this.mine.agy?.quota ? this.mine.agy : null, "agy", (x) => x.quota && (!this.mine.agy?.plan || x.plan === this.mine.agy.plan));
    if (agy?.quota) {
      const q = agy.quota, at = agy.at ?? now;
      const b = (key, label) => q[key] && limit(label, (1 - (q[key].remaining_fraction ?? 1)) * 100, q[key].reset_in_seconds != null ? at + q[key].reset_in_seconds : null);
      out.push({ key: "gemini", name: "Gemini", plan: planName(agy.plan), limits: [
        b("gemini-5h", "5h"), b("gemini-weekly", "7d"), b("3p-5h", "5h 3rd party"), b("3p-weekly", "7d 3rd party"),
      ].filter(Boolean) });
    }
    this.local = out;
    this.compose();
  }

  // Other machines answer on their own time: one that hangs holds up only its row.
  loadMachines(cx) {
    const ready = (machines() ?? []).filter((m) => m.name && m.layout === "ready").map((m) => m.name);
    for (const m of Object.keys(this.machineRows)) if (!ready.includes(m)) delete this.machineRows[m];
    for (const m of Object.keys(this.remote)) if (!ready.includes(m)) delete this.remote[m];
    for (const m of ready) {
      if (this.fetching.has(m)) continue;
      this.fetching.add(m);
      cx.spawn(async (cx) => {
        const r = await exec("sh", ["-c", REMOTE], { on: m }).catch(() => null);
        const [c, g, account] = (r?.stdout ?? "").split("\n");
        const json = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
        const claude = json(c);
        const row = claude?.api || claude?.bedrock ? await apiRow(m) : null;
        this.fetching.delete(m);
        if ((machines() ?? []).some((x) => x.name === m && x.layout === "ready")) {
          this.machineRows[m] = row;
          this.remote[m] = { claude: claude && { ...claude, account: account?.trim() || null }, agy: json(g) };
        }
        this.build();
        cx.notify();
      });
    }
    this.compose();
  }

  // This computer's rows, with other machines' after its Claude.
  compose() {
    const at = this.local.findIndex((s) => s.key === "claude") + 1;
    this.all = [...this.local.slice(0, at), ...Object.values(this.machineRows).filter(Boolean), ...this.local.slice(at)];
    this.pick();
  }

  // What Options says to show.
  pick() {
    const o = shared("sidebar.options") ?? {};
    const want = { claude: o.usageClaude !== false, codex: o.usageCodex !== false, gemini: o.usageGemini !== false };
    const services = o.usage === false ? [] : (this.all ?? []).filter((s) => want[s.service ?? s.key] !== false);
    // Without a Claude limits row there is nowhere to put the switch. Keep Credit accessible.
    this.creditToggleAvailable = inLayout() && services.some((s) => s.key === "claude") && services.some((s) => s.key === CREDIT);
    this.creditVisible = shared(CREDIT_VISIBLE) === true;
    this.services = this.creditToggleAvailable && !this.creditVisible ? services.filter((s) => s.key !== CREDIT) : services;
    this.fit();
  }

  // The block's height: every row, plus the open ones' limits.
  fit() {
    if (!inLayout()) return;
    const narrow = sidebarNarrow();
    const h = this.services.length
      ? narrow
        ? 8 + this.services.length * COMPACT_ROW
        : 6 + this.services.reduce((n, s) => n + ROW + (this.open.has(s.key) ? (s.days ? TABS + GRAPH + Math.max(1, spendIn(s.days, this.period(s).days).models.length) * LIMIT : Math.max(1, s.limits?.length ?? 0) * LIMIT) + 4 : 0), 0)
      : 0;
    if (h !== this.height) { this.height = h; run("layout.resize", { id: BLOCK, px: h }); }
  }

  toggle(key, cx) {
    if (this.open.has(key)) this.open.delete(key); else this.open.add(key);
    setShared("over9k.usageOpen", [...this.open]);
    this.fit();
    cx.notify();
  }

  // The limit a service's row shows: the one picked for it, or else its fullest.
  headline(s) {
    if (!s.limits?.length) return null;
    return s.limits.find((l) => l.label === this.picked[s.key]) ?? s.limits.reduce((a, b) => (b.used > a.used ? b : a));
  }

  // The tab a row billed by use is on: the one picked for it, or its default, or else the day.
  period(s) {
    return PERIODS.find((p) => p.label === this.picked[s.key]) ?? (s.defaultTab && PERIODS.find((p) => p.label === s.defaultTab)) ?? PERIODS[PERIODS.length - 1];
  }

  pickPeriod(key, label, cx) {
    this.picked[key] = label;
    setShared("over9k.usageHeadline", this.picked);
    this.fit();
    cx.notify();
  }

  pickHeadline(key, label, cx) {
    if (this.picked[key] === label) delete this.picked[key]; else this.picked[key] = label;
    setShared("over9k.usageHeadline", this.picked);
    this.fit();
    cx.notify();
  }

  color(t, used) {
    return used >= 80 ? t.ansi1 : used >= 50 ? t.ansi3 : t.ansi2;
  }

  creditToggle(t, compact = false) {
    return h_flex().id("usage-credit-toggle").flex_none().size(compact ? 13 : 18).rounded(4)
      .items_center().justify_center().cursor_pointer().text_size(compact ? 10 : 12).font_semibold()
      .text_color(this.creditVisible ? t.accent : t.muted).hover((el) => el.bg(t.hover).text_color(t.accent))
      .tooltip(this.creditVisible ? "Hide Claude Credit" : "Show Claude Credit")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        setShared(CREDIT_VISIBLE, shared(CREDIT_VISIBLE) !== true);
        this.pick();
        cx.notify();
      })
      .child("$");
  }

  serviceIcon(s, size, t) {
    if (s.key === CREDIT) {
      return h_flex().size(size).flex_none().rounded(4).bg(t.raised).items_center().justify_center()
        .text_size(Math.max(9, size - 4)).font_bold().text_color(t.accent).child("$");
    }
    const svc = s.service ?? s.key;
    if (svc === "claude") return image("icons/claude.svg").w(size).h(size).flex_none();
    if (svc === "codex") return image("icons/codex.svg").w(size).h(size).flex_none();
    if (svc === "gemini") return svg("icons/gemini.svg").size(size).flex_none().text_color("#a78bfa");
    return null;
  }

  // On its own: one line across the bottom. Each service's name, plan, its headline
  // limit and when it resets; hover shows every limit.
  strip(t, cx) {
    return h_flex().size_full().px(12).gap(18).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(12)
      .children(this.services.map((s) => {
        const top = this.headline(s);
        const p = s.days && this.period(s), sum = s.days && spendIn(s.days, p.days);
        const all = s.days ? [SPEND_TIP, ...sum.models.map((x) => `${x.name}: ${money(x.cost)}`)].join("\n")
          : (s.limits ?? []).map((l) => `${l.label}: ${Math.round(l.used)}%${l.left != null ? `, resets in ${left(l.left)}` : ""}`).join("\n");
        return h_flex().id(`strip-${s.key}`).flex_none().gap(6).items_center().when(Boolean(all), (el) => el.tooltip(all))
          .child(div().text_color(t.muted).child(s.name))
          .when(Boolean(s.plan), (el) => el.child(div().px(5).py(1).rounded(4).bg(t.raised).text_size(10.5).text_color(t.accent).child(s.plan)))
          .when(Boolean(s.where), (el) => el.child(div().text_size(11).text_color(t.dim).child(s.where)))
          .when(Boolean(s.days), (el) => el.child(div().text_size(11).text_color(t.dim).child(p.tab)).child(div().text_color(t.foreground).child(money(sum.total))))
          .when(Boolean(top), (el) => el.child(div().text_color(this.color(t, top.used)).child(`${Math.round(top.used)}%`))
            .when(top.left != null, (el) => el.child(div().text_size(11).text_color(t.dim).child(left(top.left)))));
      }))
      .when(!this.services.length, (el) => el.child(div().text_color(t.dim).child("No usage yet: start Claude Code, Codex or Antigravity")));
  }

  render(cx) {
    const t = theme();
    const o = JSON.stringify([shared("sidebar.options") ?? {}, shared(CREDIT_VISIBLE) === true, inLayout()]);
    if (o !== this.seenOptions) { this.seenOptions = o; this.pick(); }
    if (!inLayout()) return this.strip(t, cx);
    const narrow = sidebarNarrow();
    if (narrow !== this.lastNarrow) {
      this.lastNarrow = narrow;
      cx.timer.after(1, () => this.fit());
    }
    if (narrow) {
      return v_flex().w_full().py(4).px(6).border_t(1).border_color(t.border).bg(t.chrome).text_size(11)
        .children(this.services.map((s) => {
          const top = this.headline(s);
          const p = s.days && this.period(s), sum = s.days && spendIn(s.days, p.days);
          const hasBal = Boolean(s.days) && s.balance != null;
          const rem = hasBal ? Math.max(0, s.balance - (s.spentSince ?? 0)) : null;
          const val = s.days ? (hasBal ? `$${Math.round(rem)}` : money(sum.total)) : top ? `${Math.round(top.used)}%` : "";
          const valColor = s.days
            ? (hasBal && rem <= 5 ? t.ansi1 : hasBal ? t.ansi2 : t.foreground)
            : top ? this.color(t, top.used) : t.muted;
          const tip = s.days
            ? (hasBal
              ? `${s.name}：剩餘 ${money(rem)}（起始 ${money(s.balance)}）`
              : `${s.name} (${p.label})：${money(sum.total)}`)
            : [`${s.name}${s.plan ? ` (${s.plan})` : ""}`, ...(s.limits ?? []).map((l) => `${l.label}: ${Math.round(l.used)}%${l.left != null ? ` · ${left(l.left)}` : ""}`)].join("\n");
          const ic = this.serviceIcon(s, 14, t);
          return h_flex().id(`usage-compact-${s.key}`).h(COMPACT_ROW).px(4).gap(4).items_center().justify_between().rounded(4)
            .hover((x) => x.bg(t.hover))
            .tooltip(tip)
            .child(ic ?? div().text_color(t.muted).child(s.name.slice(0, 1)))
            .when(this.creditToggleAvailable && s.key === "claude", (el) => el.child(this.creditToggle(t, true)))
            .child(div().flex_none().font_semibold().text_color(valColor).child(val));
        }));
    }
    const dim = (s) => div().text_size(11).text_color(t.dim).child(s);
    return v_flex().w_full().pt(3).px(10).border_t(1).border_color(t.border).bg(t.chrome).text_size(12.5)
      .children(this.services.map((s, i) => {
        const open = this.open.has(s.key);
        const top = this.headline(s);
        const p = s.days && this.period(s), sum = s.days && spendIn(s.days, p.days);
        // A model keeps its colour across the tabs: by its rank over all of them.
        const palette = [t.accent, t.ansi3, t.ansi5, t.ansi6, t.ansi2, t.ansi1];
        const color = (name) => palette[Math.max(0, spendIn(s.days, 30).models.findIndex((x) => x.name === name)) % palette.length];
        const shown = s.days?.slice(-p.days) ?? [];
        const most = Math.max(...shown.map((d) => spendIn([d], 1).total), 0);
        return v_flex().w_full()
          .when(i > 0, (el) => el.border_t(1).border_color(t.border))
          .child(h_flex().id(`usage-${s.key}`).h(ROW).px(4).gap(6).items_center().rounded(6).cursor_pointer()
            .hover((x) => x.bg(t.hover))
            .on_click((_e, cx) => this.toggle(s.key, cx))
            // Name and plan shrink too (the name is cut) once the reset time is gone,
            // so the right side never moves.
            .child(h_flex().min_w(0).flex_shrink(1).gap(6).items_center().overflow_hidden()
              .when(Boolean(this.serviceIcon(s, 14, t)), (el) => el.child(this.serviceIcon(s, 14, t)))
              .child(div().min_w(0).truncate().text_color(t.muted).child(s.name))
              .when(Boolean(s.plan), (el) => el.child(div().flex_shrink_0().px(5).py(1).rounded(4).bg(t.raised).text_size(10.5).text_color(t.accent).child(s.plan)))
              .when(Boolean(s.where), (el) => el.child(dim(s.where).min_w(0).truncate())))
            .when(this.creditToggleAvailable && s.key === "claude", (el) => el.child(this.creditToggle(t)))
            // The reset time gives way first when the sidebar is narrow (cut, then
            // gone); the dot, the % (fixed width, right-aligned) and the arrow stay put.
            .child(h_flex().flex_1().min_w(0).justify_end().overflow_hidden()
              .when(Boolean(s.days), (el) => el.child(dim(s.balance != null ? "rem" : p.tab)))
              .when(Boolean(top) && !open && top.left != null, (el) => el.child(h_flex().id(`reset-${s.key}`).min_w(0).gap(3).items_center().tooltip(`Resets in ${left(top.left)}`)
                .child(dim(left(top.left)).min_w(0).truncate()))))
            .when(Boolean(top) && !open, (el) => el
              .child(div().w(32).flex_none().flex().justify_end().text_color(this.color(t, top.used)).child(`${Math.round(top.used)}%`)))
            .when(Boolean(s.days), (el) => {
              const hasBal = s.balance != null;
              const rem = hasBal ? Math.max(0, s.balance - (s.spentSince ?? 0)) : null;
              const val = hasBal ? money(rem) : money(sum.total);
              const tip = hasBal
                ? `起始 ${money(s.balance)}（${s.sinceLabel ?? ""}）· 已估花費 ${money(s.spentSince ?? 0)}。${SPEND_TIP}`
                : `Last ${p.label}. ${SPEND_TIP}`;
              return el.child(div().id(`spend-${s.key}`).flex_none().pl(6)
                .text_color(hasBal && rem <= 5 ? t.ansi1 : hasBal ? t.ansi2 : t.foreground)
                .tooltip(tip).child(val));
            })
            .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(8).flex_none().flex_shrink_0().text_color(t.dim)))
          .when(open && Boolean(s.days), (el) => el.child(v_flex().px(4).pb(4)
            .child(h_flex().h(TABS).pb(4).gap(2).children(PERIODS.map((x) => h_flex().id(`tab-${s.key}-${x.label}`).flex_1().h_full().items_center().justify_center()
              .rounded(4).cursor_pointer().text_size(11).tooltip(`Show the last ${x.label}`)
              .when(x === p, (b) => b.bg(t.raised)).text_color(x === p ? t.foreground : t.muted)
              .hover((b) => b.bg(t.hover))
              .on_click((_e, cx) => this.pickPeriod(s.key, x.label, cx))
              .child(x.tab))))
            // A bar a day, stacked by model. Always 30 slots, filled from the left, so a bar is
            // as wide on every tab. The whole of a slot is its hover, however short its bar;
            // the slots after the last bar show the period's total.
            .child(h_flex().h(GRAPH).pb(4).children([...shown.map((d) => {
              const day = spendIn([d], 1);
              return v_flex().id(`day-${s.key}-${d.day}`).flex_1().h(GRAPH - 4).pr(1).justify_end().hover((b) => b.bg(t.hover))
                .tooltip([`${dayName(d.day)}: ${money(day.total)}`, ...day.models.map((x) => `${x.name}: ${money(x.cost)}`)].join("\n"))
                .when(!day.models.length, (b) => b.child(div().w_full().h(1).flex_none().bg(t.raised)))
                .children(day.models.map((x) => div().w_full().flex_none().bg(color(x.name)).h(Math.max(1, (x.cost / most) * (GRAPH - 4)))));
            }), ...Array.from({ length: 30 - shown.length }, (_, i) => div().id(`rest-${s.key}-${i}`).flex_1().h(GRAPH - 4)
              .tooltip([`Last ${p.label}: ${money(sum.total)}`, ...sum.models.map((x) => `${x.name}: ${money(x.cost)}`)].join("\n")))]))
            .when(!sum.models.length, (el) => el.child(div().h(LIMIT).flex().items_center().text_size(11.5).text_color(t.dim).child("No cost in this period")))
            .children(sum.models.map((x) => h_flex().h(LIMIT).items_center().gap(7).text_size(11.5)
              .child(div().w(7).h(7).flex_none().rounded(4).bg(color(x.name)))
              .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(x.name))
              .child(div().flex_none().text_color(t.foreground).child(money(x.cost)))))))
          .when(open && Boolean(s.limits), (el) => el.child(v_flex().px(4).pb(4).children([...s.limits].sort((a, b) => (b.label === this.picked[s.key]) - (a.label === this.picked[s.key])).map((l) =>
            h_flex().id(`limit-${s.key}-${l.label}`).h(LIMIT).items_center().gap(7).text_size(11.5).rounded(4).cursor_pointer()
              .hover((x) => x.bg(t.hover))
              .on_click((_e, cx) => this.pickHeadline(s.key, l.label, cx))
              .tooltip(l.label === this.picked[s.key] ? "Unpin as headline number" : "Pin as headline number")
              .child(div().w(82).flex_none().truncate().text_color(l.label === this.picked[s.key] ? t.accent : t.muted).child(l.label))
              .child(div().flex_1().h(3).rounded(2).bg(t.raised)
                .child(div().h(3).rounded(2).bg(this.color(t, l.used)).w(`${Math.max(l.used > 0 ? 3 : 0, l.used)}%`)))
              .child(div().w(30).flex_none().flex().justify_end().text_color(this.color(t, l.used)).child(`${Math.round(l.used)}%`))
              .child(div().w(44).flex_none().flex().justify_end().text_size(10.5).text_color(t.dim).child(l.left != null ? left(l.left) : ""))))));
      }));
  }
}
