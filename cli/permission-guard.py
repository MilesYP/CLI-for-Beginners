#!/usr/bin/env python3
"""Unified permission mode manager and PreToolUse / PermissionRequest hook for Claude Code, agy, and Codex.

Modes (per Herdr terminal session, default = "ask"):
  - "ask"  (💬 每次都問): Ask before any file write/edit or shell command execution.
  - "safe" (🚧 刪改才問): Auto-allow normal reads/edits/commands; ask ONLY on file deletion,
                         forced overwrite of existing files, or destructive git/system commands.
  - "full" (🚀 最高權限): Auto-allow tool executions for the current session.

State file: ~/.cache/over9k/usage/permissions.json
Usage:
  permission-guard.py get [terminal_id] [cwd]
  permission-guard.py set <ask|safe|full> [terminal_id] [cwd]
  permission-guard.py hook <claude|agy|codex-pre|codex-perm|activity>   (reads hook JSON from stdin)
  permission-guard.py connect [src_dir] [--agents claude,codex,agy] [--codex-theme] [--default MODE]
  permission-guard.py disconnect [--agents claude,codex,agy] [--codex-theme]
  permission-guard.py hooks-status
"""

import glob
import json
import os
import re
import runpy
import sqlite3
import subprocess
import sys
import time

from permission_mode import DEFAULT_MODE, VALID_MODES, resolve_mode

STATE_PATH = os.path.expanduser("~/.cache/over9k/usage/permissions.json")
AGY_TITLES_PATH = os.path.expanduser("~/.cache/over9k/usage/agy-titles.json")
AGY_SUMMARIES_DB = os.path.expanduser("~/.gemini/antigravity-cli/conversation_summaries.db")
AGY_PRESENCE_DIR = os.path.expanduser("~/.gemini/antigravity-cli/presence")
AGY_HISTORY_PATH = os.path.expanduser("~/.gemini/antigravity-cli/history.jsonl")

READONLY_TOOLS = {
    # agy
    "read_file", "view_file", "view_file_outline", "view_code_item",
    "list_dir", "grep_search", "find_by_name", "search_web", "read_url_content",
    # Claude Code
    "Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch", "TodoRead",
}

SHELL_TOOLS = {
    "run_command", "Bash", "bash", "shell", "exec_command", "container.exec", "local_shell",
}

WRITE_OVERWRITE_TOOLS = {
    "write_file", "Write", "create_file",
}

DESTRUCTIVE_CMD_RE = re.compile(
    r"""(?ix)
    (?:^|[;&|()\s`])
    (?:
        sudo\s+
      | (?:rm|rmdir|unlink|trash|shred|srm)\s+
      | find\b[^\n;|&]*\s-(?:delete|exec\s+rm)\b
      | (?:mv|cp)\s+[^\n;|&]*-[A-Za-z]*f[A-Za-z]*\b
      | dd\s+
      | truncate\s+
      | git\s+(?:
            reset\s+--hard\b
          | clean\b[^\n;|&]*-[A-Za-z]*f
          | checkout\s+--\b
          | restore\b
          | push\s+[^\n;|&]*(?:--force|-f\b)
          | branch\s+-D\b
        )
      | (?:mkfs|diskutil\s+erase|killall)\b
    )
    """
)


def load_state():
    try:
        with open(STATE_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {"default": DEFAULT_MODE, "sessions": {}}


def save_state(state):
    os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
    tmp = f"{STATE_PATH}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    os.replace(tmp, STATE_PATH)


def get_mode(term_id=None, cwd=None):
    tid = term_id or os.environ.get("HC_TERMINAL_ID") or ""
    return resolve_mode(load_state(), tid, cwd)


def set_mode(mode, term_id=None, cwd=None):
    if mode not in VALID_MODES:
        mode = DEFAULT_MODE
    state = load_state()
    sessions = state.setdefault("sessions", {})
    if term_id:
        sessions[term_id] = mode
    if cwd:
        sessions[f"cwd:{cwd}"] = mode
        try:
            sessions[f"cwd:{os.path.realpath(cwd)}"] = mode
        except Exception:
            pass
    state["updated_at"] = int(time.time())
    save_state(state)
    return mode


def clean_title_str(raw_str, max_len=42):
    if not isinstance(raw_str, str):
        return ""
    s = re.sub(r"[\x00-\x1f\x7f-\x9f]+", " ", raw_str).strip()
    if not s or s.lower() == "antigravity":
        return ""
    if len(s) > max_len:
        return s[:max_len].rstrip() + "…"
    return s


def emit_osc_title_to_parent_tty(title):
    """Write OSC 0 terminal title escape sequence directly to the parent agy process's controlling PTY."""
    if not title or title == "Antigravity":
        return
    try:
        pid = os.getppid()
        for _ in range(3):
            if pid <= 1:
                break
            out = subprocess.check_output(["ps", "-o", "tty=,ppid=", "-p", str(pid)], text=True, stderr=subprocess.DEVNULL).strip()
            if not out:
                break
            parts = out.split()
            tty = parts[0] if parts else ""
            if tty and tty != "??":
                dev_path = f"/dev/{tty}"
                if os.path.exists(dev_path) and os.access(dev_path, os.W_OK):
                    with open(dev_path, "wb", buffering=0) as tf:
                        tf.write(f"\033]0;{title}\007".encode("utf-8"))
                    return
            pid = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    except Exception:
        pass


def query_agy_db_summaries():
    """Read official conversation summaries (title, preview, workspace_uris) from agy's conversation_summaries.db."""
    if not os.path.isfile(AGY_SUMMARIES_DB):
        return []
    live_locks = set()
    if os.path.isdir(AGY_PRESENCE_DIR):
        for fn in os.listdir(AGY_PRESENCE_DIR):
            if fn.endswith(".lock"):
                live_locks.add(fn[:-5])

    rows_out = []
    try:
        uri = f"file:{AGY_SUMMARIES_DB}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=1.5)
        cur = conn.cursor()
        cur.execute(
            "SELECT conversation_id, title, preview, workspace_uris, last_modified_time "
            "FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 40"
        )
        for cid, title, preview, ws_json, mtime in cur.fetchall():
            best = clean_title_str(title) or clean_title_str(preview)
            if not best:
                continue
            workspaces = []
            if ws_json:
                try:
                    uris = json.loads(ws_json)
                    if isinstance(uris, list):
                        for u in uris:
                            if isinstance(u, str) and u.startswith("file://"):
                                workspaces.append(u[7:])
                            elif isinstance(u, str):
                                workspaces.append(u)
                except Exception:
                    pass
            rows_out.append({
                "id": cid,
                "title": best,
                "raw_title": clean_title_str(title),
                "preview": clean_title_str(preview),
                "workspaces": workspaces,
                "live": cid in live_locks,
                "mtime": str(mtime or ""),
            })
        conn.close()
    except Exception:
        pass
    return rows_out


def sync_all_agy_titles(payload=None, cwd=None, term_id=None):
    """Query agy's official conversation_summaries.db + presence locks, update agy-titles.json, and return the session title."""
    try:
        with open(AGY_TITLES_PATH, "r", encoding="utf-8") as f:
            cache = json.load(f)
            if not isinstance(cache, dict):
                cache = {}
    except Exception:
        cache = {}

    by_cwd = {}
    by_term = cache.get("by_term") if isinstance(cache.get("by_term"), dict) else {}
    by_conv = {}

    explicit = ""
    payload_cid = ""
    if isinstance(payload, dict):
        for k in ("conversation_title", "session_name", "title"):
            val = clean_title_str(payload.get(k))
            if val:
                explicit = val
                break
        if not explicit and isinstance(payload.get("conversation"), dict):
            explicit = clean_title_str(payload["conversation"].get("title"))
        for k in ("conversation_id", "conversationId", "session_id", "sessionId"):
            if isinstance(payload.get(k), str) and payload.get(k):
                payload_cid = payload[k]
                break
        if not cwd:
            cwd = (payload.get("workspace") or {}).get("current_dir") or payload.get("cwd") or ""

    db_rows = query_agy_db_summaries()
    # Populate by_conv and by_cwd (prefer live presence sessions first, then newest mtime)
    for r in reversed(db_rows):
        cid = r["id"]
        by_conv[cid] = r
        for ws in r["workspaces"]:
            if not r["live"] and ws in by_cwd:
                continue
            by_cwd[ws] = r["title"]
            try:
                by_cwd[os.path.realpath(ws)] = r["title"]
            except Exception:
                pass
    # Second pass: ensure live sessions always win for their workspace
    for r in reversed(db_rows):
        if r["live"]:
            for ws in r["workspaces"]:
                by_cwd[ws] = r["title"]
                try:
                    by_cwd[os.path.realpath(ws)] = r["title"]
                except Exception:
                    pass

    resolved = explicit
    if not resolved and payload_cid and payload_cid in by_conv:
        resolved = by_conv[payload_cid]["title"]

    if not resolved and cwd:
        real_cwd = os.path.realpath(cwd)
        resolved = by_cwd.get(real_cwd) or by_cwd.get(cwd) or ""

    if not resolved and term_id:
        resolved = by_term.get(term_id) or ""

    if resolved:
        if cwd:
            by_cwd[cwd] = resolved
            try:
                by_cwd[os.path.realpath(cwd)] = resolved
            except Exception:
                pass
        if term_id:
            by_term[term_id] = resolved
        emit_osc_title_to_parent_tty(resolved)

    cache["by_cwd"] = by_cwd
    cache["by_term"] = by_term
    cache["by_conv"] = by_conv
    cache["updated_at"] = int(time.time())
    try:
        os.makedirs(os.path.dirname(AGY_TITLES_PATH), exist_ok=True)
        tmp = f"{AGY_TITLES_PATH}.tmp.{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cache, f, ensure_ascii=False, indent=2)
        os.replace(tmp, AGY_TITLES_PATH)
    except Exception:
        pass

    return resolved


def extract_tool_info(payload):
    """Extract (tool_name, args_dict, cwd) across agy, Claude Code, and Codex hook payloads."""
    cwd = payload.get("cwd") or ""
    if not cwd:
        wps = payload.get("workspacePaths")
        if isinstance(wps, list) and wps:
            cwd = wps[0]
    # agy format: {"toolCall": {"name": "...", "args": {...}}}
    tc = payload.get("toolCall")
    if isinstance(tc, dict):
        name = tc.get("name") or ""
        args = tc.get("args") if isinstance(tc.get("args"), dict) else {}
        return name, args, cwd
    # Claude Code / Codex format: {"tool_name": "...", "tool_input": {...}}
    name = payload.get("tool_name") or ""
    inp = payload.get("tool_input")
    if isinstance(inp, str):
        try:
            inp = json.loads(inp)
        except Exception:
            inp = {"command": inp}
    args = inp if isinstance(inp, dict) else {}
    return name, args, cwd


def extract_command_string(args):
    for key in ("CommandLine", "command", "cmd", "script"):
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            return val
        if isinstance(val, list) and val:
            return " ".join(str(x) for x in val)
    return ""


def is_destructive(tool_name, args, cwd):
    """Return (bool, reason) indicating if this tool call deletes or overwrites data."""
    if tool_name in SHELL_TOOLS or not tool_name:
        cmd = extract_command_string(args)
        if cmd and DESTRUCTIVE_CMD_RE.search(cmd):
            return True, f"偵測到刪除或強制覆蓋指令：{cmd[:80]}"
    if tool_name in WRITE_OVERWRITE_TOOLS:
        path = args.get("Path") or args.get("file_path") or args.get("path") or ""
        if path:
            full = path if os.path.isabs(path) else os.path.join(cwd or "", path)
            if os.path.exists(full):
                return True, f"即將覆蓋既有檔案：{os.path.basename(full)}"
    return False, ""


# Where each terminal's agent last wrote: Herdr's Files panel (cfb-files) follows it.
ACTIVITY_PATH = os.path.expanduser("~/.cache/over9k/usage/activity.json")
WRITE_TOOLS = WRITE_OVERWRITE_TOOLS | {
    "Edit", "MultiEdit", "NotebookEdit",  # Claude Code
    "replace_file_content", "multi_replace_file_content", "edit_file", "write_to_file",  # agy
    "apply_patch",  # Codex
}
PATCH_FILE_RE = re.compile(r"^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$", re.M)


def written_file(tool_name, args, cwd):
    """The file this tool call writes, as an absolute path, or None (reads and commands don't count)."""
    path = ""
    if tool_name in WRITE_TOOLS:
        for key in ("file_path", "notebook_path", "TargetFile", "AbsolutePath", "Path", "path"):
            val = args.get(key)
            if isinstance(val, str) and val.strip():
                path = val.strip()
                break
    if not path:
        # Codex patches name their files inside the patch text, also when run through the shell.
        text = args.get("input") or args.get("patch") or extract_command_string(args)
        if isinstance(text, str) and "*** Begin Patch" in text:
            m = PATCH_FILE_RE.search(text)
            if m:
                path = m.group(1)
    if not path:
        return None
    path = os.path.expanduser(path)
    if not os.path.isabs(path):
        path = os.path.join(cwd or os.getcwd(), path)
    return os.path.normpath(path)


def codex_activity_terminal(payload):
    # A resumed Codex session can inherit the address of its previous terminal.
    # Share the terminal lookup used by Agent Plans for the same hook payload.
    app_home = os.environ.get("HERDR_APP_HOME") or os.path.expanduser("~/.config/herdr-app")
    plan_hook = os.path.join(app_home, "mods", "cfb-plans", "hook", "plan.py")
    if not os.path.isfile(plan_hook):
        return os.environ.get("HC_TERMINAL_ID")  # A standalone --permission-only install.
    return runpy.run_path(plan_hook)["codex_terminal"](payload)


def record_activity(tool_name, args, cwd, client, payload):
    file = written_file(tool_name, args, cwd)
    if not file:
        return
    # Scratch and temp files aren't where the work is.
    real = os.path.realpath(file)
    if real.startswith(("/private/tmp/", "/private/var/folders/", "/tmp/", "/var/folders/")):
        return
    if client in {"activity", "codex-pre", "codex-perm"}:
        term = codex_activity_terminal(payload)
    else:
        term = os.environ.get("HC_TERMINAL_ID")
    if not term:
        return
    try:
        with open(ACTIVITY_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            data = {}
    except Exception:
        data = {}
    now = time.time()
    # Terminals quiet for a week are dropped, so the file stays small.
    data = {k: v for k, v in data.items() if isinstance(v, dict) and now - v.get("at", 0) < 7 * 86400}
    data[term] = {"dir": os.path.dirname(file), "file": file, "cwd": cwd, "at": now}
    os.makedirs(os.path.dirname(ACTIVITY_PATH), exist_ok=True)
    tmp = f"{ACTIVITY_PATH}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, ACTIVITY_PATH)


def handle_hook(client):
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        payload = {}

    tool_name, args, cwd = extract_tool_info(payload)
    try:
        record_activity(tool_name, args, cwd, client, payload)
    except Exception:
        pass
    # Codex's PostToolUse on apply_patch: only records where it wrote, decides nothing.
    if client == "activity":
        return
    mode = get_mode(os.environ.get("HC_TERMINAL_ID"), cwd)
    destructive, reason = is_destructive(tool_name, args, cwd)

    if client == "agy":
        if mode == "full":
            print(json.dumps({"decision": "allow"}))
            return
        if mode == "safe":
            if destructive:
                print(json.dumps({
                    "decision": "force_ask",
                    "reason": f"🚧 刪改才問模式：{reason}",
                }, ensure_ascii=False))
            else:
                print(json.dumps({"decision": "allow"}))
            return
        # mode == "ask" (default)
        if tool_name in READONLY_TOOLS:
            print(json.dumps({"decision": "allow"}))
        else:
            print(json.dumps({
                "decision": "force_ask",
                "reason": "💬 每次都問模式：請確認是否執行此操作",
            }, ensure_ascii=False))
        return

    if client == "claude":
        out = lambda dec, msg="": print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": dec,
                **({"permissionDecisionReason": msg} if msg else {}),
            }
        }, ensure_ascii=False))
        if mode == "full":
            out("allow")
            return
        if mode == "safe":
            if destructive:
                out("ask", f"🚧 刪改才問模式：{reason}")
            else:
                out("allow")
            return
        # mode == "ask"
        if tool_name in READONLY_TOOLS:
            out("allow")
        else:
            out("ask", "💬 每次都問模式：請確認是否執行此操作")
        return

    if client == "codex-perm":
        # Codex PermissionRequest hook
        if mode == "full":
            print(json.dumps({
                "hookSpecificOutput": {
                    "hookEventName": "PermissionRequest",
                    "decision": {"behavior": "allow"},
                }
            }))
            return
        if mode == "safe" and not destructive:
            print(json.dumps({
                "hookSpecificOutput": {
                    "hookEventName": "PermissionRequest",
                    "decision": {"behavior": "allow"},
                }
            }))
            return
        # For "ask" or destructive under "safe", return empty object so Codex prompts the user
        print("{}")
        return

    print("{}")


ALL_AGENTS = ("claude", "codex", "agy")
CODEX_BLOCKS = (
    ("# >>> permission-guard (Herdr Permission Switch)", "# <<< permission-guard"),
    ("# >>> permission-guard activity (Herdr Files follows Codex)", "# <<< permission-guard activity"),
)


def connect_hooks(repo_statusline_dir=None, agents=ALL_AGENTS, codex_theme=False):
    """Connect PreToolUse / PermissionRequest hooks for the chosen agents (claude, codex, agy).
    The Codex dark theme is only installed when codex_theme is True. Never touches
    ~/.codex/AGENTS.md, ~/.gemini/GEMINI.md or any other rules file."""
    home = os.path.expanduser("~")
    guard_cmd = f'python3 "{home}/.config/ai-statusline/permission-guard.py" hook'

    # 1. Claude Code (~/.claude/settings.json)
    claude_cfg = os.path.join(home, ".claude", "settings.json")
    if "claude" in agents and os.path.isfile(claude_cfg):
        try:
            with open(claude_cfg, "r", encoding="utf-8") as f:
                data = json.load(f)
            hooks = data.setdefault("hooks", {})
            pre = hooks.setdefault("PreToolUse", [])
            cmd_str = f'{guard_cmd} claude'
            already = any(
                any(h.get("command") == cmd_str for h in item.get("hooks", []))
                for item in pre if isinstance(item, dict)
            )
            if not already:
                pre.append({
                    "matcher": ".*",
                    "hooks": [{"type": "command", "command": cmd_str, "timeout": 5}],
                })
            # Remove static ask rules that force prompts even on Read() or override dynamic hook
            perms = data.get("permissions")
            if isinstance(perms, dict) and isinstance(perms.get("ask"), list):
                perms["ask"] = [
                    r for r in perms["ask"]
                    if r not in (f"Read({home}/*)", f"Write({home}/*)", f"Edit({home}/*)")
                ]
            with open(claude_cfg, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.write("\n")
        except Exception as e:
            sys.stderr.write(f"[permission-guard] claude settings error: {e}\n")

    # 2. Antigravity CLI agy (~/.gemini/config/hooks.json)
    agy_hooks_path = os.path.join(home, ".gemini", "config", "hooks.json")
    try:
        if "agy" not in agents:
            raise StopIteration
        os.makedirs(os.path.dirname(agy_hooks_path), exist_ok=True)
        agy_data = {}
        if os.path.isfile(agy_hooks_path):
            with open(agy_hooks_path, "r", encoding="utf-8") as f:
                raw = f.read().strip()
                if raw:
                    agy_data = json.loads(raw)
        agy_data["permission-guard"] = {
            "enabled": True,
            "PreToolUse": [
                {
                    "matcher": ".*",
                    "hooks": [
                        {
                            "type": "command",
                            "command": f'{guard_cmd} agy',
                            "timeout": 5,
                        }
                    ],
                }
            ],
        }
        with open(agy_hooks_path, "w", encoding="utf-8") as f:
            json.dump(agy_data, f, ensure_ascii=False, indent=2)
            f.write("\n")
    except StopIteration:
        pass
    except Exception as e:
        sys.stderr.write(f"[permission-guard] agy hooks error: {e}\n")

    # 3. Codex CLI (~/.codex/config.toml, ~/.codex/themes/cli-beginner-dark.tmTheme, ~/.codex/AGENTS.md)
    codex_dir = os.path.join(home, ".codex")
    if "codex" in agents and os.path.isdir(codex_dir):
        if codex_theme and repo_statusline_dir:
            theme_src = os.path.join(repo_statusline_dir, "cli-beginner-dark.tmTheme")
            if os.path.isfile(theme_src):
                themes_dir = os.path.join(codex_dir, "themes")
                os.makedirs(themes_dir, exist_ok=True)
                with open(theme_src, "rb") as sf, open(os.path.join(themes_dir, "cli-beginner-dark.tmTheme"), "wb") as df:
                    df.write(sf.read())
            # Never write ~/.codex/AGENTS.md: it is the person's own rules (often a link to a
            # shared rules file), and copying over it once wiped a person's global rules.
            # cli/codex-copy-highlight.md is a snippet the person may paste in by hand.

        codex_cfg = os.path.join(codex_dir, "config.toml")
        if os.path.isfile(codex_cfg):
            try:
                with open(codex_cfg, "r", encoding="utf-8") as f:
                    text = f.read()
                # Only when asked: replace light theme catppuccin-latte with the high-contrast dark theme
                if codex_theme:
                    text = re.sub(
                        r'(?m)^theme\s*=\s*"catppuccin-latte"\s*$',
                        'theme = "cli-beginner-dark"',
                        text,
                    )
                block_start = "# >>> permission-guard (Herdr Permission Switch)"
                block_end = "# <<< permission-guard"
                hook_block = (
                    f"{block_start}\n"
                    f"[[hooks.PermissionRequest]]\n"
                    f"[[hooks.PermissionRequest.hooks]]\n"
                    f'type = "command"\n'
                    f"command = '{guard_cmd} codex-perm || true'\n"
                    f"timeout = 5\n"
                    f"{block_end}\n"
                )
                if block_start in text and block_end in text:
                    pattern = re.compile(re.escape(block_start) + r".*?" + re.escape(block_end) + r"\n?", re.S)
                    text = pattern.sub(hook_block, text)
                else:
                    if not text.endswith("\n"):
                        text += "\n"
                    text += "\n" + hook_block
                # Where Codex wrote, for Herdr's Files panel. Its own block at the end of the
                # file: Codex trusts hooks by their place in each list, so a hook added before
                # the person's other PostToolUse hooks would make them ask for trust again.
                act_start = "# >>> permission-guard activity (Herdr Files follows Codex)"
                act_end = "# <<< permission-guard activity"
                act_block = (
                    f"{act_start}\n"
                    f"[[hooks.PostToolUse]]\n"
                    f'matcher = "^apply_patch$"\n'
                    f"[[hooks.PostToolUse.hooks]]\n"
                    f'type = "command"\n'
                    f"command = '{guard_cmd} activity || true'\n"
                    f"timeout = 5\n"
                    f"{act_end}\n"
                )
                if act_start in text and act_end in text:
                    pattern = re.compile(re.escape(act_start) + r".*?" + re.escape(act_end) + r"\n?", re.S)
                    text = pattern.sub(act_block, text)
                else:
                    if not text.endswith("\n"):
                        text += "\n"
                    text += "\n" + act_block
                with open(codex_cfg, "w", encoding="utf-8") as f:
                    f.write(text)
            except Exception as e:
                sys.stderr.write(f"[permission-guard] codex config error: {e}\n")


def _guard_hook_command(cmd):
    return isinstance(cmd, str) and "permission-guard.py" in cmd and " hook" in cmd


def disconnect_hooks(agents=ALL_AGENTS, codex_theme=False):
    """Remove only what connect_hooks added. Everything else in each file stays as it is."""
    home = os.path.expanduser("~")
    done = []
    claude_cfg = os.path.join(home, ".claude", "settings.json")
    if "claude" in agents and os.path.isfile(claude_cfg):
        try:
            with open(claude_cfg, "r", encoding="utf-8") as f:
                data = json.load(f)
            hooks = data.get("hooks") if isinstance(data.get("hooks"), dict) else {}
            pre = hooks.get("PreToolUse")
            if isinstance(pre, list):
                kept = []
                for item in pre:
                    if isinstance(item, dict) and isinstance(item.get("hooks"), list):
                        rest = [h for h in item["hooks"] if not _guard_hook_command(h.get("command"))]
                        if not rest:
                            continue
                        item = {**item, "hooks": rest}
                    kept.append(item)
                if kept != pre:
                    if kept:
                        hooks["PreToolUse"] = kept
                    else:
                        hooks.pop("PreToolUse", None)
                    with open(claude_cfg, "w", encoding="utf-8") as f:
                        json.dump(data, f, ensure_ascii=False, indent=2)
                        f.write("\n")
                    done.append("claude")
        except Exception as e:
            sys.stderr.write(f"[permission-guard] claude settings error: {e}\n")

    agy_hooks_path = os.path.join(home, ".gemini", "config", "hooks.json")
    if "agy" in agents and os.path.isfile(agy_hooks_path):
        try:
            with open(agy_hooks_path, "r", encoding="utf-8") as f:
                raw = f.read().strip()
            agy_data = json.loads(raw) if raw else {}
            if isinstance(agy_data, dict) and "permission-guard" in agy_data:
                del agy_data["permission-guard"]
                with open(agy_hooks_path, "w", encoding="utf-8") as f:
                    json.dump(agy_data, f, ensure_ascii=False, indent=2)
                    f.write("\n")
                done.append("agy")
        except Exception as e:
            sys.stderr.write(f"[permission-guard] agy hooks error: {e}\n")

    codex_cfg = os.path.join(home, ".codex", "config.toml")
    if "codex" in agents and os.path.isfile(codex_cfg):
        try:
            with open(codex_cfg, "r", encoding="utf-8") as f:
                text = f.read()
            new = text
            for start, end in CODEX_BLOCKS:
                new = re.sub(r"\n?" + re.escape(start) + r".*?" + re.escape(end) + r"\n?", "\n", new, flags=re.S)
            if codex_theme:
                new = re.sub(r'(?m)^theme\s*=\s*"cli-beginner-dark"\s*$', 'theme = "catppuccin-latte"', new)
            new = re.sub(r"\n{3,}", "\n\n", new).rstrip("\n") + "\n"
            if new != text:
                with open(codex_cfg, "w", encoding="utf-8") as f:
                    f.write(new)
                done.append("codex")
        except Exception as e:
            sys.stderr.write(f"[permission-guard] codex config error: {e}\n")
    return done


def hooks_status():
    """Which agents have the permission hook connected (read only)."""
    home = os.path.expanduser("~")
    out = {}
    try:
        with open(os.path.join(home, ".claude", "settings.json"), encoding="utf-8") as f:
            data = json.load(f)
        out["claude"] = any(
            _guard_hook_command(h.get("command"))
            for item in (data.get("hooks") or {}).get("PreToolUse", []) if isinstance(item, dict)
            for h in item.get("hooks", []) if isinstance(h, dict)
        )
    except Exception:
        out["claude"] = False
    try:
        with open(os.path.join(home, ".gemini", "config", "hooks.json"), encoding="utf-8") as f:
            raw = f.read().strip()
        out["agy"] = "permission-guard" in (json.loads(raw) if raw else {})
    except Exception:
        out["agy"] = False
    try:
        with open(os.path.join(home, ".codex", "config.toml"), encoding="utf-8") as f:
            out["codex"] = CODEX_BLOCKS[0][0] in f.read()
    except Exception:
        out["codex"] = False
    return out


def _parse_agents(args):
    """--agents claude,codex  →  ("claude", "codex"); missing → all three."""
    for i, a in enumerate(args):
        if a == "--agents" and i + 1 < len(args):
            picked = tuple(x for x in args[i + 1].split(",") if x in ALL_AGENTS)
            return picked
        if a.startswith("--agents="):
            return tuple(x for x in a.split("=", 1)[1].split(",") if x in ALL_AGENTS)
    return ALL_AGENTS


def _flag_value(args, name):
    for i, a in enumerate(args):
        if a == name and i + 1 < len(args):
            return args[i + 1]
        if a.startswith(name + "="):
            return a.split("=", 1)[1]
    return None


def main():
    argv = sys.argv[1:]
    if not argv:
        print(get_mode())
        return
    cmd = argv[0]
    if cmd == "get":
        term = argv[1] if len(argv) > 1 else None
        cwd = argv[2] if len(argv) > 2 else None
        print(get_mode(term, cwd))
    elif cmd == "set":
        mode = argv[1] if len(argv) > 1 else DEFAULT_MODE
        term = argv[2] if len(argv) > 2 else None
        cwd = argv[3] if len(argv) > 3 else None
        print(set_mode(mode, term, cwd))
    elif cmd == "hook":
        client = argv[1] if len(argv) > 1 else "claude"
        handle_hook(client)
    elif cmd == "connect":
        # connect [src_dir] [--agents claude,codex,agy] [--codex-theme] [--default ask|safe|full]
        rest = argv[1:]
        src_dir = rest[0] if rest and not rest[0].startswith("--") else os.path.dirname(os.path.abspath(__file__))
        connect_hooks(src_dir, _parse_agents(rest), "--codex-theme" in rest)
        # permissions.json keeps the person's choice; only a missing default gets one
        fresh = not os.path.isfile(STATE_PATH)
        st = load_state()
        if fresh or st.get("default") not in VALID_MODES:
            wanted = _flag_value(rest, "--default")
            st["default"] = wanted if wanted in VALID_MODES else DEFAULT_MODE
        save_state(st)
        sync_all_agy_titles()
        print("connected")
    elif cmd == "disconnect":
        # disconnect [--agents claude,codex,agy] [--codex-theme]
        rest = argv[1:]
        print(json.dumps(disconnect_hooks(_parse_agents(rest), "--codex-theme" in rest)))
    elif cmd == "hooks-status":
        print(json.dumps(hooks_status()))
    elif cmd == "agy-title":
        term = argv[1] if len(argv) > 1 else os.environ.get("HC_TERMINAL_ID", "")
        cwd = argv[2] if len(argv) > 2 else ""
        raw = sys.stdin.read() if not sys.stdin.isatty() else ""
        try:
            payload = json.loads(raw) if raw.strip() else {}
        except Exception:
            payload = {}
        title = sync_all_agy_titles(payload, cwd, term)
        print(title or "Antigravity", end="")
    elif cmd == "sync-titles":
        sync_all_agy_titles()
        try:
            with open(AGY_TITLES_PATH, "r", encoding="utf-8") as f:
                print(f.read(), end="")
        except Exception:
            print("{}")
    else:
        print(DEFAULT_MODE)


if __name__ == "__main__":
    main()
