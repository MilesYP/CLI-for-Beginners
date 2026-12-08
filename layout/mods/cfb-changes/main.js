// Changes 面板（CLI for Beginners 版）：git 分支圖＋未 commit 的修改，唯讀。
// 改寫自 Herdr 內建 `changes` mod（Apache-2.0，見 ../LICENSE-herdr-mods）：
// - 預設「紀錄」分頁：git log 畫成分支圖（時間由上往下），點一筆展開改了哪些檔案，點檔案看差異。
// - 「未 commit」分頁：原本 Changes 的內容，拿掉 Commit 輸入框與按鈕（commit 交給 AI）。
// - 標題換成目前空間（色條＋粗體名稱＋淡色底），和 Files、Plan 一致；介面文字全部繁體中文。
import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window as appWindow, shared } from "herdr";

// 空間頭像顏色，與 cfb-sidebar、cfb-files 相同，標題才會和左側清單一致。
const AVATAR_COLORS = {
  ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def",
  ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a",
};
// 分支線顏色：第 0 條（通常是主線）用主題的 muted，其餘輪流用頭像色。
const LANE_COLORS = ["#5b8def", "#22a99a", "#e3814f", "#8b7cf6", "#d9649a", "#3fae6a"];
const AI_COLORS = { Claude: "#e3814f", Codex: "#5b8def", AGY: "#3fae6a" };
const PAGE = 50, MAX_COMMITS = 500;
const ROW = 46, LANE_W = 14, LANE_X0 = 14, DOT = 9;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const baseName = (p) => String(p ?? "").replace(/\/+$/, "").split("/").pop() || p;

// 目前空間當面板標題，畫法和 Files、Plan 相同；回傳 { node, tint } 供整個標題列滿版上底色。
function spaceTitle(t) {
  const space = spaces().find((s) => s.active);
  if (!space) return { node: div().flex_none().font_semibold().child("變更"), tint: null };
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

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
// 只讀：不更新 index、不建 lock，免得資料夾監看看到自己的動作又觸發下一輪。
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}ᄀ-ᅟ⺀-꓏가-힣︐-︙︰-﹯！-｠￠-￦]/gu;
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) if (glyph.length === 1) columns++;
  return columns;
}
const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}
const STATUS_LABEL = { A: "新", M: "改", D: "刪", U: "衝", R: "改" };
// 加上／刪掉／修改的顏色：固定用亮一點的色，差異列底色與檔案狀態徽章都照這組，深色背景上也看得出來。
const ADD = "#3fbf6f", DEL = "#ef5b5b", MOD = "#e8a33d";
const statusColor = (s) => s === "A" ? ADD : s === "D" || s === "U" ? DEL : MOD;
// 檔案狀態徽章：實心淡底＋粗體字，「新／改／刪」一眼分得出來。
const statusBadge = (s) => div().flex_none().w(20).h(17).rounded(4).flex().items_center().justify_center()
  .text_size(11).font_bold().bg(statusColor(s) + "33").text_color(statusColor(s)).child(STATUS_LABEL[s] ?? s);

// 分支圖的線道：依時間順序替每筆 commit 找一條直線（線道），父 commit 沿用同一條，合併進來的另開一條。
// 每列記下要畫的線段（座標以該列左上為原點），畫的時候每列各自畫，捲動時不用重算。
function layoutGraph(commits) {
  const index = new Map(commits.map((c, i) => [c.hash, i]));
  let lanes = [];
  const lane = [];
  commits.forEach((c, i) => {
    let l = lanes.indexOf(c.hash);
    if (l < 0) { l = lanes.indexOf(null); if (l < 0) { l = lanes.length; lanes.push(null); } }
    lanes = lanes.map((x, k) => (x === c.hash && k !== l ? null : x));
    lane[i] = l;
    lanes[l] = c.parents[0] ?? null;
    for (const p of c.parents.slice(1)) {
      if (!lanes.includes(p)) { let k = lanes.indexOf(null); if (k < 0) { k = lanes.length; lanes.push(null); } lanes[k] = p; }
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
  });
  const rows = commits.map(() => ({ segs: [], through: new Map() }));
  const x = (l) => LANE_X0 + l * LANE_W, mid = ROW / 2;
  const seg = (i, s) => rows[i].segs.push(s);
  const pass = (from, to, l, color) => { for (let r = from; r <= to; r++) { seg(r, { kind: "line", x1: x(l), y1: 0, x2: x(l), y2: ROW, color }); rows[r].through.set(l, color); } };
  commits.forEach((c, i) => {
    const lc = lane[i];
    c.parents.forEach((p, k) => {
      const j = index.get(p);
      if (j === undefined) { // 父 commit 不在這一頁：直線拉到底
        const color = lc; seg(i, { kind: "line", x1: x(lc), y1: mid, x2: x(lc), y2: ROW, color });
        rows[i].through.set(lc, color); pass(i + 1, commits.length - 1, lc, color); return;
      }
      const lp = lane[j];
      if (lp === lc) {
        seg(i, { kind: "line", x1: x(lc), y1: mid, x2: x(lc), y2: ROW, color: lc }); rows[i].through.set(lc, lc);
        pass(i + 1, j - 1, lc, lc);
        seg(j, { kind: "line", x1: x(lc), y1: 0, x2: x(lc), y2: mid, color: lc });
      } else if (k === 0) { // 分支線：沿自己的線道往下，到父 commit 那列才彎過去
        seg(i, { kind: "line", x1: x(lc), y1: mid, x2: x(lc), y2: ROW, color: lc }); rows[i].through.set(lc, lc);
        pass(i + 1, j - 1, lc, lc);
        seg(j, { kind: "curve", x1: x(lc), y1: 0, x2: x(lp), y2: mid, color: lc });
      } else { // 合併線：在合併的那列彎出去，再沿父 commit 的線道往下
        seg(i, { kind: "curve", x1: x(lc), y1: mid, x2: x(lp), y2: ROW, color: lp }); rows[i].through.set(lp, lp);
        pass(i + 1, j - 1, lp, lp);
        seg(j, { kind: "line", x1: x(lp), y1: 0, x2: x(lp), y2: mid, color: lp });
      }
    });
  });
  const width = LANE_X0 + Math.max(0, ...lane) * LANE_W + 12;
  return { lane, rows, width };
}

export default class Changes extends View {
  init(_props, cx) {
    this.tab = localStorage.getItem("cfb-changes.tab") === "changes" ? "changes" : "history";
    this.scope = localStorage.getItem("cfb-changes.scope") === "head" ? "head" : "all";
    this.limit = PAGE;
    this.files = []; this.commits = []; this.graph = null; this.expanded = null; this.commitFiles = [];
    this.rows = []; this.longest = 0; this.gutterChars = 4;
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = appWindow()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.dirtyAt + 400) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now();
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) { return this.context === context && key() === context.key; }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.context?.key) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0 };
      this.root = null; this.files = []; this.commits = []; this.graph = null; this.expanded = null; this.commitFiles = [];
      this.open = null; this.setLines([]); this.error = null; this.note = null; this.limited = false; this.limit = PAGE;
      this.loading = false;
    }
    const context = this.context;
    context.catchUp = false; context.dirtyAt = 0; context.pollAt = Date.now() + 10000;
    if (!cwd || this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) { this.root = null; this.files = []; this.commits = []; this.graph = null; this.error = "這個資料夾沒有 git"; return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const [files, history] = [await this.loadStatus(git), await this.loadHistory(git)];
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.files = files.list; this.hasHead = files.hasHead; this.limited = files.limited; this.error = null;
        this.commits = history.commits; this.branch = history.branch; this.graph = layoutGraph(history.commits);
        if (this.expanded && !this.commits.some(c => c.hash === this.expanded)) { this.expanded = null; this.commitFiles = []; }
        if (this.open?.kind === "work" && !this.files.some((f) => f.path === this.open.path)) { this.open = null; this.setLines([]); }
        if (this.open?.kind === "work") await this.loadDiff(context).catch(() => {});
      } catch (e) { if (this.current(context)) this.error = String(e?.message ?? e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async loadStatus(git) {
    const status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
    if (status.code !== 0) throw new Error(status.stderr);
    const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
    const hasHead = (await git(["rev-parse", "--verify", "-q", "HEAD"])).code === 0;
    const tracked = shown.some(entry => !entry.startsWith("??"));
    const stats = {};
    const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
    for (const result of results) {
      if (result.code !== 0) throw new Error(result.stderr);
      for (const entry of result.stdout.split("\0")) {
        const [a, d, ...parts] = entry.split("\t");
        if (!parts.length) continue;
        const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
        stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
      }
    }
    const list = shown.map(entry => {
      const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
      const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
      const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
      return { path, status: s, fresh, ...(stats[path] ?? { add: 0, del: 0 }) };
    });
    return { list, hasHead, limited: entries.length > 1000 };
  }

  async loadHistory(git) {
    const head = await git(["rev-parse", "--verify", "-q", "HEAD"]);
    if (head.code !== 0) return { commits: [], branch: null };
    const branch = (await git(["branch", "--show-current"])).stdout.trim() || "（未在分支上）";
    const range = this.scope === "all" ? ["--branches", "--remotes", "--tags", "HEAD"] : ["HEAD"];
    const log = await git(["log", ...range, "--date-order", `-n${this.limit}`, "--date=format-local:%m/%d %H:%M", "--format=%H%x1f%P%x1f%D%x1f%ad%x1f%s%x1e"]);
    if (log.code !== 0) throw new Error(log.stderr);
    // 還沒推上遠端的 commit：只有設定了遠端才標，沒有遠端的 repo 不標。
    let unpushed = new Set();
    if ((await git(["remote"])).stdout.trim()) {
      const local = await git(["rev-list", "--branches", "--not", "--remotes", `-n${MAX_COMMITS}`]);
      if (local.code === 0) unpushed = new Set(local.stdout.split("\n").filter(Boolean));
    }
    const commits = log.stdout.split("\x1e").map(s => s.replace(/^\n/, "")).filter(Boolean).map(rec => {
      const [hash, parents, refs, at, subject] = rec.split("\x1f");
      const ai = (subject.match(/^\[(Claude|Codex|AGY)\]/) ?? [])[1] ?? null;
      const names = refs.split(",").map(r => r.trim()).filter(Boolean)
        .map(r => r.replace(/^HEAD -> /, "").replace(/^tag: /, "標籤 "))
        .filter(r => r !== "HEAD" && !r.endsWith("/HEAD"));
      return { hash, parents: parents.split(" ").filter(Boolean), refs: names, at, ai,
        subject: ai ? subject.replace(/^\[(Claude|Codex|AGY)\]\s*/, "") : subject, unpushed: unpushed.has(hash) };
    });
    return { commits, branch };
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  // 點一筆 commit：展開／收合它改了哪些檔案。
  expand(commit, cx) {
    if (this.expanded === commit.hash) { this.expanded = null; this.commitFiles = []; cx.notify(); return; }
    this.expanded = commit.hash; this.commitFiles = null;
    if (this.open?.kind === "commit") { this.open = null; this.setLines([]); }
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async (cx) => {
      try {
        const base = commit.parents[0] ?? EMPTY_TREE;
        const r = await exec("git", [...READ, "diff", "--name-status", "-z", "--no-renames", base, commit.hash], { cwd: root, on });
        if (r.code !== 0) throw new Error(r.stderr);
        const parts = r.stdout.split("\0").filter(Boolean), list = [];
        for (let i = 0; i + 1 < parts.length; i += 2) list.push({ status: parts[i][0], path: parts[i + 1] });
        if (this.current(context) && this.expanded === commit.hash) this.commitFiles = list.slice(0, 300);
      } catch (e) { if (this.current(context)) { this.commitFiles = []; this.note = `讀不到這筆 commit 的檔案：${e?.message ?? e}`; } }
      cx.notify();
    });
    cx.notify();
  }

  // 點檔案：在下方顯示差異（綠＝加上的行、紅＝刪掉的行）。再點一次收起。
  pick(open, cx) {
    const same = this.open && this.open.kind === open.kind && this.open.path === open.path && this.open.hash === open.hash;
    this.open = same ? null : open; this.setLines([]); this.note = null;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.loadDiff(context); }
      catch (e) { if (this.current(context)) this.note = `無法顯示差異（檔案太大或無法讀取）：${e?.message ?? e}`; }
      cx.notify();
    });
    cx.notify();
  }

  async loadDiff(context) {
    const open = this.open, root = this.root, on = this.on;
    if (!open) return;
    let lines;
    if (open.kind === "commit") {
      const commit = this.commits.find(c => c.hash === open.hash);
      const r = await exec("git", [...READ, "diff", "--no-ext-diff", "--no-textconv", "--no-color", commit?.parents[0] ?? EMPTY_TREE, open.hash, "--", open.path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? ["二進位檔或沒有文字差異"] : all.slice(first);
    } else {
      const file = this.files.find((f) => f.path === open.path);
      if (!file) return;
      if (file.fresh || (!this.hasHead && file.status === "A")) {
        const text = await readTextFile(`${root}/${open.path}`, { on }).catch(() => null);
        if (text === null) lines = ["無法預覽這個檔案（二進位、太大或無法讀取）"];
        else if (text.includes("\0")) lines = ["二進位檔，沒有文字差異"];
        else {
          file.add = countLines(text);
          lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
        }
      } else {
        const r = await exec("git", [...READ, "diff", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", open.path], { cwd: root, on });
        if (r.code !== 0) throw new Error(r.stderr);
        const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
        lines = first < 0 ? [file.binary ? "二進位檔有變動" : "沒有文字差異"] : all.slice(first);
      }
    }
    if (this.current(context) && this.open === open) this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "…（這行太長，已截斷）" : line));
  }

  setTab(tab, cx) {
    this.tab = tab; localStorage.setItem("cfb-changes.tab", tab);
    this.open = null; this.setLines([]); this.note = null; cx.notify();
  }

  setScope(scope, cx) {
    this.scope = scope; localStorage.setItem("cfb-changes.scope", scope);
    this.limit = PAGE; this.expanded = null; this.commitFiles = []; this.open = null; this.setLines([]);
    this.refresh(cx); cx.notify();
  }

  more(cx) { this.limit = Math.min(MAX_COMMITS, this.limit + PAGE); this.refresh(cx); cx.notify(); }

  // 主線用深淺主題都看得清楚的灰；其他顏色要是 #rrggbb，後面還會加透明度。
  laneColor(t, l) { return l === 0 ? (settings()?.dark === false ? "#6b7480" : "#a7b0ba") : LANE_COLORS[(l - 1) % LANE_COLORS.length]; }

  // 一列的分支圖：本列經過的線段＋這筆 commit 的圓點。
  graphCell(t, i, height = ROW, through = null) {
    const g = this.graph, cell = div().relative().flex_none().w(g.width).h(height);
    if (through) { // 展開的檔案清單：只畫穿過去的直線
      return cell.children([...through.entries()].map(([l, c]) => window.paint_path(
        PathBuilder.stroke(2).move_to(LANE_X0 + l * LANE_W, 0).line_to(LANE_X0 + l * LANE_W, height).build(), this.laneColor(t, c))
        .absolute().top(0).left(0).size_full()));
    }
    const row = g.rows[i], l = g.lane[i], selected = this.expanded === this.commits[i].hash;
    const paths = row.segs.map(s => {
      const start = PathBuilder.stroke(2).move_to(s.x1, s.y1);
      const path = s.kind === "line" ? start.line_to(s.x2, s.y2)
        : start.cubic_bezier_to(s.x2, s.y2, s.x1, (s.y1 + s.y2) / 2, s.x2, (s.y1 + s.y2) / 2);
      return window.paint_path(path.build(), this.laneColor(t, s.color)).absolute().top(0).left(0).size_full();
    });
    const r = selected ? DOT / 2 + 2 : DOT / 2, cxp = LANE_X0 + l * LANE_W;
    return cell.children(paths).child(div().absolute().left(cxp - r).top(ROW / 2 - r).size(r * 2).rounded(r)
      .bg(this.laneColor(t, l)).border_2().border_color(t.background));
  }

  historyView(t) {
    if (!this.graph) return [];
    const out = [];
    this.commits.forEach((c, i) => {
      const color = this.laneColor(t, this.graph.lane[i]), open = this.expanded === c.hash;
      out.push(h_flex().id(`c-${c.hash}`).h(ROW).flex_none().pr(10).items_center().cursor_pointer()
        .when(open, e => e.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.expand(c, cx))
        .child(this.graphCell(t, i))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().truncate().text_size(13).text_color(t.foreground).tooltip(c.subject).child(c.subject))
          .child(h_flex().gap(5).items_center().text_size(11).text_color(t.dim).overflow_hidden()
            .child(div().flex_none().child(c.at))
            .child(div().flex_none().px(5).rounded(4).font_semibold()
              .bg((AI_COLORS[c.ai] ?? t.dim) + "26").text_color(AI_COLORS[c.ai] ?? t.muted).child(c.ai ?? "未標 AI"))
            .children(c.refs.slice(0, 2).map(r => div().flex_none().px(5).rounded(4).border_1()
              .border_color(color + "88").text_color(color).child(r === "main" || r === "master" ? `${r} 主線` : r)))
            .when(c.unpushed, e => e.child(div().flex_none().text_color(t.blocked).tooltip("這筆還沒推上 GitHub（遠端）").child("↑ 未 push"))))));
      if (open) {
        const through = this.graph.rows[i].through, list = this.commitFiles;
        const lines = list === null ? [div().text_color(t.dim).child("讀取中…")]
          : !list.length ? [div().text_color(t.dim).child("這筆沒有檔案變動")]
          : list.map(f => {
            const on = this.open?.kind === "commit" && this.open.hash === c.hash && this.open.path === f.path;
            return h_flex().id(`cf-${c.hash}-${f.path}`).h(24).gap(6).px(6).items_center().rounded(5).cursor_pointer()
              .when(on, e => e.bg(t.selected)).hover(s => s.bg(t.hover))
              .on_click((_e, cx) => this.pick({ kind: "commit", hash: c.hash, path: f.path }, cx))
              .child(statusBadge(f.status))
              .child(div().flex_1().min_w(0).truncate().text_size(12).tooltip(f.path).child(f.path));
          });
        const height = Math.max(1, (list?.length || 1)) * 24 + 10;
        out.push(h_flex().flex_none().bg(t.selected).child(this.graphCell(t, i, height, through))
          .child(v_flex().flex_1().min_w(0).py(5).pr(8).children(lines)));
      }
    });
    if (this.commits.length >= this.limit && this.limit < MAX_COMMITS) out.push(
      div().id("c-more").m(10).h(30).flex_none().rounded(7).flex().items_center().justify_center().cursor_pointer()
        .bg(t.raised).text_size(12).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.more(cx)).child(`載入更早的 ${PAGE} 筆`));
    return out;
  }

  workView(t) {
    if (!this.files.length) return [];
    return this.files.map((f) => {
      const parts = f.path.split("/"), name = parts.pop(), on = this.open?.kind === "work" && this.open.path === f.path;
      return h_flex().id(`w-${f.path}`).h(28).flex_none().px(8).mx(6).gap(8).items_center().rounded(7).cursor_pointer()
        .when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.pick({ kind: "work", path: f.path }, cx))
        .child(statusBadge(f.status))
        .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
        .when(f.add > 0, (e) => e.child(div().text_size(11).font_semibold().text_color(ADD).child(`+${f.add}`)))
        .when(f.del > 0, (e) => e.child(div().text_size(11).font_semibold().text_color(DEL).child(`−${f.del}`)));
    });
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    const color = kind === "+" ? ADD : kind === "-" ? DEL : null;
    return h_flex().w_full().h(height).flex_none().gap(8).when(Boolean(color), (e) => e.bg(color + "2e"))
      .child(div().w(3).h_full().flex_none().when(Boolean(color), (e) => e.bg(color)))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(color ?? t.dim).child(number === undefined ? "" : String(number)))
      .child(div().w(12).flex_none().font_bold().text_color(color ?? t.dim).child(kind === "+" ? "+" : kind === "-" ? "−" : ""))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  tabButton(t, id, label, count) {
    const on = this.tab === id;
    return h_flex().id(`tab-${id}`).h(26).px(11).gap(5).items_center().rounded(7).cursor_pointer().text_size(13)
      .bg(on ? t.raised : t.background).text_color(on ? t.foreground : t.dim).when(on, e => e.font_semibold())
      .hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => this.setTab(id, cx))
      .child(label)
      .when(count > 0, e => e.child(div().px(6).rounded(8).text_size(11).font_semibold().bg(t.blocked + "33").text_color(t.blocked).child(String(count))));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), size = settings().font_size;
    const history = this.tab === "history";
    const body = history ? this.historyView(t) : this.workView(t);
    const empty = this.error || (this.loading && !this.root ? "讀取中…" : !this.root ? "沒有資料夾"
      : history ? "還沒有任何 commit" : "沒有還沒 commit 的修改");
    const diffTitle = this.open ? (this.open.kind === "commit" ? `${this.open.path}（${this.open.hash.slice(0, 7)}）` : this.open.path) : "";
    const header = spaceTitle(t);
    return v_flex().id("cfb-changes").size_full().min_h(0).overflow_hidden().rounded(10).bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13)
      // 標題列：目前空間＋重新整理，與 Files、Plan 的標題列同高同樣式。
      .child(h_flex().w_full().h(48).flex_none().pl(12).pr(10).gap(6).items_center().border_b(1).border_color(t.border)
        .when(Boolean(header.tint), el => el.bg(header.tint))
        .child(header.node)
        .child(div().flex_1().min_w(0))
        .child(div().id("cc-refresh").size(26).flex_none().rounded(6).flex().items_center().justify_center().cursor_pointer()
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("重新整理")
          .on_click((_e, cx) => { if (this.context) this.context.catchUp = true; this.refresh(cx); cx.notify(); })
          .child(svg("mods/cfb-changes/refresh.svg").size(15))))
      // 分頁：紀錄／未 commit；紀錄分頁右邊是「全部分支／目前分支」切換。
      .child(h_flex().w_full().flex_none().px(10).pt(8).pb(6).gap(4).items_center()
        .child(this.tabButton(t, "history", "紀錄", 0))
        .child(this.tabButton(t, "changes", "未 commit", this.files.length))
        .child(div().flex_1())
        .when(history && Boolean(this.root), el => el.child(h_flex().flex_none().h(24).p(2).gap(2).rounded(7).bg(t.raised).text_size(11)
          .children([["all", "全部分支", "顯示所有分支，看得到平行開發的線"], ["head", "目前分支", `只看目前分支（${this.branch ?? ""}）的紀錄`]].map(([id, label, tip]) =>
            div().id(`scope-${id}`).h(20).px(8).flex().items_center().rounded(5).cursor_pointer().tooltip(tip)
              .bg(this.scope === id ? t.background : t.raised).text_color(this.scope === id ? t.foreground : t.dim)
              .when(this.scope === id, e => e.font_semibold())
              .on_click((_e, cx) => this.setScope(id, cx)).child(label))))))
      .when(!history && this.limited, el => el.child(div().px(12).pb(4).text_size(11).text_color(t.dim).child("只列出前 1,000 個修改的檔案")))
      .child(div().flex_1().min_h(60).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("cc-list").absolute().inset_0().overflow_y_scroll().pb(6).children(body)
          .when(!body.length, e => e.child(div().p(12).text_color(t.dim).child(empty))))
        .child(Scrollbar.vertical("cc-list").absolute().inset_0()))
      .when(Boolean(this.note), (e) => e.child(div().px(12).py(6).text_size(11).text_color(t.ansi1).child(this.note)))
      // 下方差異：點了檔案才出現，佔面板下半部。
      .when(Boolean(this.open), el => el.child(v_flex().h_1_2().flex_none().min_h(0)
        .child(h_flex().h(28).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.muted)
          .child(div().flex_1().min_w(0).truncate().tooltip(diffTitle).child(diffTitle))
          .child(div().flex_none().px(5).rounded(4).font_semibold().bg(ADD + "33").text_color(ADD).child("+ 加上")).child(div().flex_none().px(5).rounded(4).font_semibold().bg(DEL + "33").text_color(DEL).child("− 刪掉"))
          .child(div().id("cc-diff-close").size(20).flex_none().rounded(5).flex().items_center().justify_center().cursor_pointer()
            .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("收起差異")
            .on_click((_e, cx) => { this.open = null; this.setLines([]); cx.notify(); }).child("✕")))
        .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
          .child(div().id("cc-diff-x").size_full().overflow_x_scrollbar()
            .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 48)).h_full()
              .child(v_virtual_list("cc-diff", this.rows.length, rowHeight(size), (i) => String(i),
                (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full())))
          .child(Scrollbar.vertical("cc-diff").viewport_from_layout().absolute().inset_0()))))
      .when(!this.open && Boolean(this.root) && body.length > 0, el => el.child(div().px(12).py(6).flex_none().text_size(11).text_color(t.dim)
        .child(history ? "點一筆看改了哪些檔案，再點檔案看改了哪幾行" : "點檔案看改了哪幾行")));
  }
}
