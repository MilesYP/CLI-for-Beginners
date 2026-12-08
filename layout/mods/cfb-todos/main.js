// To-do 面板（CLI for Beginners 版）：唯讀顯示目前專案的進度現況（STATUS.yaml）。
// STATUS.yaml 由進度 MCP（ProgressHub）寫入：工作項目、誰負責、狀態、下一步、待決、共用檔鎖。
// 卡片預設折疊，只顯示名稱與狀態列；點開看下一步、存檔點與驗收。
// 本面板只讀不寫：要改進度，對 AI 說「更新進度」「接手 PH-xxx」。這樣待辦只有一份，不會分岔。
// 找檔：從目前空間的資料夾往上找 STATUS.yaml（最多 4 層），找不到就顯示「還沒接入」。
// 讀檔：每 4 秒重讀一次（視窗看不到時暫停），內容沒變就不重畫。YAML 用 vendor/js-yaml.mjs（MIT）解析。
// 原本的 over9k-todos（自己記待辦、叫 AI 做某一項）已整個換掉；授權見 ../LICENSE-herdr-over9k。
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, focused, readTextFile, theme, shared, window as appWindow } from "herdr";
import { load as parseYaml } from "./vendor/js-yaml.mjs";

const AVATAR_COLORS = {
  ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def",
  ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a",
};
const AI_COLORS = { Claude: "#e3814f", Codex: "#5b8def", AGY: "#3fae6a" };
const STATES = {
  in_progress: ["進行中", "#1ea465"], waiting: ["等待", "#e0a030"], paused: ["暫停", "#8b8fb8"],
  todo: ["待辦", "#4f86c6"], done: ["完成", "#22a8cc"], cancelled: ["取消", "#6b7480"],
};
const ORDER = ["in_progress", "waiting", "paused", "todo", "done", "cancelled"];
const OPEN_STATES = new Set(["in_progress", "waiting", "paused", "todo"]);
const RESULTS = { passed: ["通過", "#3fbf6f"], failed: ["未通過", "#ef5b5b"], not_run: ["未驗", "#8a95a3"] };
const baseName = (p) => String(p ?? "").replace(/\/+$/, "").split("/").pop() || p;
const parent = (p) => p.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
const text = (v) => (v === null || v === undefined ? "" : String(v));
// 時間顯示成「12/05 13:36」；讀不懂就原樣顯示。
function when(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(text(v));
  return m ? `${m[2]}/${m[3]} ${m[4]}:${m[5]}` : text(v);
}

// 目前空間當面板標題，畫法和 Files、Changes、Plan 相同；回傳 { node, tint } 供整個標題列滿版上底色。
function spaceTitle(t, space) {
  if (!space) return { node: div().flex_none().font_semibold().child("進度"), tint: null };
  const key = (shared("space.colors") ?? {})[space.id] ?? "ansi6";
  const accent = key.startsWith("#") ? key : (AVATAR_COLORS[key] ?? t[key] ?? t.dim);
  const tint = /^#[0-9a-f]{6}$/i.test(accent) ? accent + "1f" : t.hover;
  const termId = focused()?.terminal || null;
  const node = h_flex().flex_shrink(1).min_w(0).gap(8).items_center()
    .tooltip(space.folder ? baseName(space.folder) : space.name)
    .child(div().w(5).h(20).rounded(3).flex_none().bg(accent))
    .child(div().min_w(0).truncate().text_size(16.5).font_bold().text_color(t.foreground).child(space.name))
    .when(Boolean(termId), (el) => el.child(
      div().flex_none().px(6).py(2).rounded(5).bg(t.background).text_size(11.5).font_semibold().text_color(t.muted).tooltip(`終端代號：${termId}`).child(termId)
    ));
  return { node, tint };
}

const chip = (label, color) => div().flex_none().px(5).rounded(4).text_size(11).font_bold().bg(color + "33").text_color(color).child(label);

export default class Progress extends View {
  init(_props, cx) {
    this.scope = localStorage.getItem("cfb-todos.scope") === "all" ? "all" : "open";
    this.only = null; this.expanded = null;
    this.reload(cx);
    cx.timer.every(4000, (cx) => { if (appWindow()?.visible !== false) this.reload(cx); });
  }

  // 目前空間的資料夾＋所在電腦；切換空間時整個重來。
  where() {
    const space = spaces().find((s) => s.active);
    return { space, folder: space?.folder ?? null, on: space?.machine ?? null, key: JSON.stringify([space?.id, space?.folder, space?.machine]) };
  }

  reload(cx) {
    const { folder, on, key } = this.where();
    if (key !== this.key) {
      this.key = key; this.path = null; this.raw = null; this.data = null; this.error = null; this.only = null; this.expanded = null;
      this.searched = false; this.loading = false;
    }
    if (!folder || this.loading) return;
    this.loading = true;
    const visit = key;
    cx.spawn(async (cx) => {
      try {
        // 先試上次找到的位置；沒有就往上找最多 4 層。
        const candidates = this.path ? [this.path] : [];
        for (let dir = folder, i = 0; i < 5; i++, dir = parent(dir)) {
          const p = `${dir.replace(/\/+$/, "")}/STATUS.yaml`;
          if (!candidates.includes(p)) candidates.push(p);
          if (dir === "/") break;
        }
        let found = null, raw = null;
        for (const p of candidates) {
          raw = await readTextFile(p, { on }).catch(() => null);
          if (raw !== null) { found = p; break; }
        }
        if (visit !== this.key) return;
        this.searched = true;
        if (!found) { this.path = null; this.raw = null; this.data = null; this.error = null; return; }
        if (found === this.path && raw === this.raw) return;
        this.path = found; this.raw = raw;
        const data = parseYaml(raw);
        if (!data || typeof data !== "object" || !Array.isArray(data.work_items)) throw new Error("不是進度 MCP 的 STATUS.yaml（找不到 work_items）");
        this.data = data; this.error = null;
      } catch (e) {
        if (visit === this.key) { this.data = null; this.error = `讀不懂 STATUS.yaml：${e?.message ?? e}`; }
      } finally {
        if (visit === this.key) this.loading = false;
        cx.notify();
      }
    });
  }

  setScope(scope, cx) { this.scope = scope; localStorage.setItem("cfb-todos.scope", scope); this.only = null; cx.notify(); }

  card(t, item) {
    const [label, color] = STATES[item.state] ?? [text(item.state), "#8a95a3"];
    const owner = item.owner?.ai, open = this.expanded === item.id;
    const waiting = item.waiting && item.waiting.on ? `等：${text(item.waiting.on)}` : "";
    const checks = Array.isArray(item.verification) ? item.verification.slice(-3).reverse() : [];
    return v_flex().id(`p-${item.id}`).mx(10).mb(6).px(10).py(9).flex_none().rounded(8).border_1().cursor_pointer()
      .bg(open ? t.selected : t.surface).border_color(open ? t.accent : t.border).hover((s) => s.border_color(t.input))
      .on_click((_e, cx) => { this.expanded = open ? null : item.id; cx.notify(); })
      .child(h_flex().gap(6).items_center()
        .child(div().flex_none().text_size(11).font_semibold().text_color(t.dim).child(text(item.id)))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).tooltip(text(item.title)).child(text(item.title)))
        .child(owner ? chip(owner, AI_COLORS[owner] ?? "#8a95a3") : div().flex_none().px(5).rounded(4).text_size(11).bg(t.raised).text_color(t.dim).child("沒人負責")))
      .child(h_flex().mt(4).gap(6).items_center().text_size(11.5).text_color(t.dim)
        .child(chip(label, color))
        .child(div().flex_1().min_w(0).truncate().tooltip(text(item.stage)).child(text(item.stage)))
        .when(Boolean(waiting), (e) => e.child(div().flex_none().max_w(120).truncate().text_color(STATES.waiting[1]).tooltip(waiting).child(waiting))))
      // 預設只顯示上面兩列（名稱、狀態），點卡片才展開下一步、存檔點與驗收。
      .when(open, (e) => e.child(v_flex().mt(8).pt(8).gap(3).border_t(1).border_color(t.border).text_size(12)
        .when(Boolean(item.next_action), (d) => d.child(div().text_size(11).text_color(t.dim).child("下一步"))
          .child(div().mb(4).text_color(t.foreground).line_height(1.5).child(text(item.next_action))))
        .child(div().text_size(11).text_color(t.dim).child(`最近存檔點${item.updated_at ? `（${when(item.updated_at)}${item.updated_by?.ai ? ` · ${item.updated_by.ai}` : ""}）` : ""}`))
        .child(div().text_color(t.foreground).line_height(1.5).child(text(item.checkpoint) || "（還沒有存檔點）"))
        .when(Boolean(item.waiting?.reason), (d) => d.child(div().mt(4).text_size(11).text_color(t.dim).child("在等什麼")).child(div().line_height(1.5).child(text(item.waiting?.reason))))
        .child(div().mt(4).text_size(11).text_color(t.dim).child("最近驗收"))
        .children(checks.length ? checks.map((v) => {
          const [rl, rc] = RESULTS[v?.result] ?? [text(v?.result), "#8a95a3"];
          return h_flex().gap(6).items_center().child(chip(rl, rc)).child(div().flex_1().min_w(0).truncate().tooltip(text(v?.evidence)).child(text(v?.check)));
        }) : [div().text_color(t.dim).child("還沒有驗收紀錄")])));
  }

  body(t) {
    const d = this.data, items = d.work_items.filter((x) => x && typeof x === "object");
    const shown = items.filter((x) => (this.scope === "all" || OPEN_STATES.has(x.state)) && (!this.only || x.state === this.only));
    const counts = {};
    for (const x of items) if (OPEN_STATES.has(x.state)) counts[x.state] = (counts[x.state] ?? 0) + 1;
    const decisions = Array.isArray(d.decisions) ? d.decisions : [];
    const locks = Array.isArray(d.locks) ? d.locks : [];
    const out = [];
    // 狀態統計：點一個只看那一種，再點一次全部。
    out.push(h_flex().flex_none().px(10).pt(8).pb(6).gap(6).items_center().flex_wrap()
      .children(ORDER.filter((s) => counts[s]).map((s) => {
        const on = this.only === s, [label, color] = STATES[s];
        return h_flex().id(`only-${s}`).h(22).px(8).gap(5).items_center().rounded(11).cursor_pointer().text_size(12)
          .bg(on ? color + "33" : t.raised).text_color(on ? t.foreground : t.muted).hover((x) => x.text_color(t.foreground))
          .tooltip(on ? "再點一次顯示全部" : `只看「${label}」`)
          .on_click((_e, cx) => { this.only = on ? null : s; cx.notify(); })
          .child(div().size(7).rounded(4).bg(color)).child(`${label} ${counts[s]}`);
      }))
      .child(div().flex_1())
      .child(h_flex().flex_none().h(24).p(2).gap(2).rounded(7).bg(t.raised).text_size(11)
        .children([["open", "需接續", "只列還沒完成的工作"], ["all", "全部", "連完成、取消的也列出"]].map(([id, label, tip]) =>
          div().id(`scope-${id}`).h(20).px(8).flex().items_center().rounded(5).cursor_pointer().tooltip(tip)
            .bg(this.scope === id ? t.background : t.raised).text_color(this.scope === id ? t.foreground : t.dim)
            .when(this.scope === id, (e) => e.font_semibold())
            .on_click((_e, cx) => this.setScope(id, cx)).child(label)))));
    // 待你決定：有就置頂、橘框。
    out.push(div().flex_none().px(12).pt(8).pb(4).text_size(11).font_semibold().text_color(decisions.length ? STATES.waiting[1] : t.dim)
      .child(decisions.length ? `待你決定 ${decisions.length}` : "待你決定：無"));
    for (const dec of decisions) out.push(div().flex_none().mx(10).mb(6).px(10).py(8).rounded(8).border_1()
      .border_color(STATES.waiting[1] + "66").bg(STATES.waiting[1] + "1f").text_size(12.5).line_height(1.45)
      .child(`${text(dec.id)}${dec.work_id ? `（${text(dec.work_id)}）` : ""}：${text(dec.text)}`));
    // 工作卡片，依狀態分組。
    for (const s of ORDER) {
      const group = shown.filter((x) => x.state === s);
      if (!group.length) continue;
      out.push(div().flex_none().px(12).pt(10).pb(4).text_size(11).font_semibold().text_color(t.accent).child(`${STATES[s][0]} ${group.length}`));
      for (const item of group) out.push(this.card(t, item));
    }
    if (!shown.length) out.push(div().px(12).py(8).text_color(t.dim).child(this.only ? "這個狀態沒有工作" : "沒有需要接續的工作"));
    out.push(v_flex().flex_none().mt(6).px(12).py(8).border_t(1).border_color(t.border).text_size(11).text_color(t.dim).line_height(1.5)
      .child(`共用檔鎖：${locks.length ? locks.map((l) => `${text(l.path)}（${text(l.holder?.ai)}）`).join("、") : "無"}`)
      .child("只看不改，資料來自 STATUS.yaml；要改進度請對 AI 說「更新進度」。"));
    return out;
  }

  render(cx) {
    const t = theme(), { space, key } = this.where();
    if (key !== this.key) this.reload(cx);
    let content;
    if (!space?.folder) content = [div().p(14).text_color(t.dim).child("沒有資料夾")];
    else if (this.error) content = [div().p(14).text_color(t.ansi1).line_height(1.5).child(this.error)];
    else if (this.data) content = this.body(t);
    else if (!this.searched) content = [div().p(14).text_color(t.dim).child("讀取中…")];
    else content = [div().p(14).text_size(13).text_color(t.dim).line_height(1.6)
      .child("這個專案還沒接入進度 MCP（找不到 STATUS.yaml），所以沒有可顯示的工作項目。接入後會自動出現。")];
    const header = spaceTitle(t, space);
    return v_flex().id("cfb-progress").size_full().min_h(0).overflow_hidden().rounded(10).bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13)
      .child(h_flex().w_full().h(48).flex_none().pl(12).pr(10).gap(6).items_center().border_b(1).border_color(t.border)
        .when(Boolean(header.tint), (el) => el.bg(header.tint))
        .child(header.node)
        .child(div().flex_1().min_w(0))
        .child(div().id("pg-refresh").size(26).flex_none().rounded(6).flex().items_center().justify_center().cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(this.path ? `重新讀取 ${this.path}` : "重新讀取")
          .on_click((_e, cx) => { this.raw = null; this.reload(cx); cx.notify(); })
          .child(svg("mods/cfb-todos/refresh.svg").size(15))))
      .child(v_flex().id("pg-scroll").flex_1().min_h(0).pb(8).overflow_y_scrollbar().children(content));
  }
}
