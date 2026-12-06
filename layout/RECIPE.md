# CLI for Beginners

A calm, dark Herdr workbench for people who run Claude Code, Codex and Antigravity (`agy`) side by side and are new to the terminal. The left sidebar lists spaces, then every agent grouped by space with its live status, then how much of each AI's quota is left. Terminals sit as rounded cards in the middle. A right panel, closed until asked for, switches between Files (with an in-place preview), Changes, the agent's Plan and To-do (the project's progress). A status bar at the bottom holds a three-way permission switch for the focused agent.

![CLI for Beginners with a coffee itinerary and a completed Plan](preview.png)

The preview shows a demo workspace; names of spaces outside the demo are replaced with demo names.

## What you see

Left to right, top to bottom. Colors are theme names, so the layout follows the person's theme.

- **Sidebar**, 268px wide, `chrome` background, not resizable by drag (min 44, max 480; it narrows to a 76px rail on macOS, 44px elsewhere, from the toggle in the brand row). Top to bottom:
  - **Brand row**, 46px, draggable window area: the Herdr mark and name, a search button and the sidebar toggle. On macOS the traffic lights sit at (12, 16), so the row leaves room for them.
  - **Spaces**, half of the remaining height (min 90px): one row per space with a colored initial tile, the active one on a `selected` background; `+` makes a space, a grip reorders.
  - **Agents**, the other half (min 90px): heading "Agents" and a layers button that picks the grouping (Priority, Grouped by space, Grouped by main space, Grouped by prefix). Grouped by space shows a header per space (a bar in the space's avatar color on a tinted ground, the name in bold, a count chip, the fold arrow at the right), then one row per agent hanging from a `├`/`└` line: program icon, the agent's title (the conversation topic the agent reports), the space name dimmed, time since its state changed, and a status mark at the right. Clicking a space in Spaces scrolls Agents so that space's header sits at the top, in one move; a blank tail lets the last spaces reach the top too.
  - **Usage**, 150px: one section per AI (Claude, Codex, Gemini) with a plan badge (`Pro`, `Plus`), and 5h / 7d rows, each a thin bar with a percentage and the time until it resets. Bars are green under 50%, yellow from 50%, red from 80%. Claude can show `Credit Est.` with the remaining prepaid dollars. Each section folds. A service whose quota ran out stays listed at 100% and counts down to its reset (Codex reads the newest reading among its 20 most recent sessions).
  - **Footer**, 69px: Settings and Add machine (Herdr's own `workspace-chrome` footer).
- **Work column**, the rest of the width:
  - **Tab bar**, 42px tall (it grows when tabs wrap onto more lines): tabs 29px tall with the program icon, name and a status mark; `+` for a new tab. At the right, toolbar actions in this order: To-do, Changes, Files, Plan, then `⋮`. A 36px block at the far right holds the "Show sidebar / Hide sidebar" toggle for the right panel, level with the toolbar's first line.
  - **Body**, 8px padding and gap: the active tab's terminals as cards (terminal padding 14 × 12), and the **right panel**, 368px (280–900), hidden at start. The panel is a stack showing one of Files, Changes, Plan, To-do.
  - **Status bar**, 30px: machine, git branch, agent count and how many need you; at the right "權限 (<program>):" and three buttons — `💬 每次都問` (`#3B4252`), `🚧 刪改才問` (`#2563EB`), `🚀 最高權限` (`#EA580C`), white text, the active one filled — then the command palette hint.
- Dividers are 1px `border`; the window has no title bar.

## How it behaves

- **Agent status** in the sidebar and on tabs:
  - working — an amber spinner turning every 0.9s;
  - blocked — a red-tinted pill "Needs you" (a `!` in the narrow rail);
  - done (finished while you weren't looking) — a filled blue dot and bright title until you open it;
  - idle — a small hollow ring, dimmed title.
  Right-click an agent: mark unread (blue dot back), mark read, pin / unpin. Hovering a row swaps the time for a pin button. **A pinned agent stays in its own space and moves to the top of it**, with a small pin beside its name; only the Priority grouping, which has no spaces, gathers pins in a "Pinned" section.
- **Tab names follow the agent**: a tab takes the topic the agent puts in its terminal title, and keeps following it. A name the person typed is theirs and is never replaced; an agent's own name ("Claude Code", "Codex", "Antigravity") is never treated as typed, so a tab opened from the new-tab menu still follows its topic.
- **Toolbar**: clicking an action opens the panel on it, clicking again closes the panel. `⋮` opens a list of every action with a checkbox: click a row to show or hide that action; the list stays open. Actions can also be dragged to reorder, or dropped on `⋮` to hide. The choice is kept per layout.
- **Files**: titled with the active space (its color bar and name); a tree of the space's folder. It follows the focused agent: when the agent writes a file, the tree moves to that file's folder and highlights it (reads and plain commands don't move it). Picking a folder, a breadcrumb, up or home holds the tree there with a "已停住" chip; Escape, a click on the chip or the keyboard leaving the panel lets it follow again. An open preview's folder comes before the agent's. Clicking a file previews it in a pane split to the right of the terminal; previewing another file replaces the picture in the same pane. `Cmd`-click on a path or `file://` link in a terminal does the same. While a preview is open, Files follows the previewed file's folder and highlights it, with line-icon buttons for up a folder and back to the project root. Arrow keys step through files; a two-finger pinch zooms. Previews cover images, PDF, Markdown with Mermaid, HTML, tables, JSON, audio (inline bar), video (opens outside) and `.pptx` decks.
- **Plan**: the top bar shows the plan's space (color bar and name) in place of a "Plan" title, the tools staying at the right; under it the session row (program icon, tab name, pin, the sidebar's status mark). Then the steps the focused agent published, numbered, with a progress bar ("2 of 5"), the current step on a `selected` row with a spinner, finished steps checked. Sub-agents the agent dispatched hang under the step that sent them, nested by parent, with "Dispatched" / "Reported"; a sub-agent that publishes its own steps expands to show them with ✓ / ● / ○. `Clear` asks "Clear?" and needs a second click within 3 seconds.
- **To-do**: a read-only view of the project's `STATUS.yaml` (written by the ProgressHub progress MCP): counts per state, open decisions, one card per work item (owner, state, stage, next step; click for the last checkpoint and checks), and file locks. Projects without a `STATUS.yaml` show a short note.
- **Permission switch**: applies to the focused agent's session only; the agent's own status line changes color with it.

## Built from

- `layouts/cli-for-beginners.json`, cloned from Herdr's `main` (0.1.16): `root` row (`titlebar: none`, `traffic_lights: [12,16]`, `background: canvas`, `link_handlers: ["cfb-preview"]`) →
  - `sidebar` column: `brand` (`cfb-sidebar`, view `brand`), `sidebar-lists` column with `spaces` (`cfb-sidebar`) and `agents` (`cfb-sidebar`, view `agents`), `usage` (`cfb-usage`), `sidebar-footer` (shipped `workspace-chrome`, `footer: true`);
  - `work` column: `tabs-row` row with `tabs` (`cfb-tabs`, `props.buttons` = the four panel actions, `rememberPanels`) and `panel-toggle` (`cfb-sidebar`, view `panel-toggle`); `work-body` row with `main` (the active tab) and `panel` column → `panel-body` stack of `files` (`cfb-files`, `open: split-right`), `changes` (`cfb-changes`), `plans` (`cfb-plans`), `todos` (`cfb-todos`); `status` (`cfb-status`).
- Mods: `cfb-sidebar`, `cfb-tabs`, `cfb-usage`, `cfb-files`, `cfb-preview`, `cfb-plans`, `cfb-todos`, `cfb-status`, `cfb-changes` (rewritten from the shipped `changes`: a read-only git branch graph plus uncommitted changes, titled with the active space, no commit box); shipped `workspace-chrome`.
- Herdr functions: `spaces`, `agents`, `panes`, `layout`, `shared`/`setShared`, `run` (`tab.rename`, `terminal.pin`, `pane.focus`, `layout.show`/`hide`/`select`/`resize`/`toggle`), `openOverlay`, `knownAgents`, `readTextFile`/`writeTextFile`, `watchFolder`, `exec`.
- Programs it runs: `python3` (Plan hook, usage cost, permission guard), `sh`, `git` and `gh` (branch and pull-request state in the sidebar; `gh` reaches github.com), and for previews `pdftoppm`, `ffplay`, `open`.
- Files outside its own folders: `cfb-plans` reads plans from `data/cfb-plans/`; `cfb-usage` reads quota caches in `~/.cache/over9k/usage/`; `cfb-files` reads `activity.json` there (each terminal's last written file, kept by the permission guard, and for Codex by a PostToolUse hook on `apply_patch` that `connect` appends to `~/.codex/config.toml`); `cfb-todos` reads `STATUS.yaml` from the active space's folder or up to four folders above it (parsed with the bundled js-yaml 4.1.0, MIT); `cfb-status` reads and writes `~/.cache/over9k/usage/permissions.json`.
- The agent side lives outside this folder, in the repo's `cli/` (installed by `install.sh`): the shared status line, the permission-guard hook, the Claude and agy usage caches, and agy's title script. Plan needs its hook connected in each CLI (the ⚙ in the Plan panel, or `python3 mods/cfb-plans/hook/plan.py connect claude|codex|agy`). These only add marked blocks to the CLIs' settings and never replace a whole file.

## Watch out

- Block ids are fixed: `panel`, `panel-body`, `plans`, `usage`, `tabs-row`, `tabs`. `cfb-tabs` resizes `tabs-row` when tabs wrap; `cfb-usage` draws a strip at the bottom of the window if no block is called `usage`.
- Every toolbar action's `action.target` must be a child id of `panel-body`.
- Keep the panel near 368px: the panel mods are drawn for that width.
- Without the `cli/` part the layout still works, but Plan stays empty, the usage bars show nothing, the permission switch changes nothing, and agy tabs keep the program's name.
- A tab's name counts as typed by the person only once an agent runs in it; before that the agent may still be starting.
- Shared keys keep their original names (`better-tabs.names`, `better-tabs.toolbar`, `better-sidebar.unread`, `cria-file-preview.*`, …) so saved state carries over from earlier builds.
- Previews that need `pdftoppm` or `ffplay` fall back quietly when those programs are missing.

## Done when

- `herdr-app check` passes for every `cfb-*` mod, `layout.switch {"name":"cli-for-beginners"}` succeeds, and `herdr-app status` shows no errors.
- The sidebar shows spaces, then agents grouped by space with status marks, then the three usage sections.
- Spaces can be dragged into two levels of foldable local folders. Top-level folder tiles align with the space avatars; the fold arrow sits at the right. Right-click a folder to move it up or down among spaces and folders at the same level. The avatar badge shows each space's agent count. The macOS rail uses 20px Space and Agent icons and short names (initials of several words, else the first four letters; CLI-for-Beginners → CfB) in both Spaces and Agents headers, the headers as a color bar on a tinted ground; Agent rows keep the muted `└` and right-aligned statuses. See the [narrow Agents illustration](../docs/narrow-agents.png).
- Pinning an agent keeps it in its space, first, with a pin beside its name.
- A tab opened from the new-tab menu as "Claude Code" renames itself to the agent's topic; a tab renamed by hand keeps its name.
- The toolbar reads To-do, Changes, Files, Plan, `⋮`; `⋮` lists all four actions with checkboxes to hide or show each.
- With tabs wrapped onto two lines, the sidebar toggle stays level with the toolbar.
- After connecting a CLI, an agent that splits its work into steps shows them in Plan and checks them off as it goes.
