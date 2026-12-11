#!/usr/bin/env python3
"""Agent Plans for Herdr: hook and CLI that keep each agent's plan in one JSON file.

Hooks (JSON on stdin, always exit 0, never block the agent):
  plan.py claude   Claude Code: PostToolUse(ExitPlanMode|TodoWrite|TaskCreate|TaskUpdate),
                   TaskCreated, TaskCompleted, Stop
  plan.py codex    Codex: Stop (<proposed_plan> in the last message), UserPromptSubmit,
                   PostToolUse(update_plan)
  On Stop, a plan whose only open stage is the last one is finished: agents forget the last `next`.

CLI for agents (the terminal comes from $HC_TERMINAL_ID, or --terminal <id> before the command):
  plan.py next                      current stage done, the next one becomes current
  plan.py done                      every stage done
  plan.py mark <n> done|doing|todo  set stage n (from 1)
  plan.py toggle <n>                stage n done <-> not done (the Plan panel's stage marks)
  plan.py set --title "T" "doing:step" "todo:step" ...
  plan.py clear
  plan.py show

Connecting the hooks (used by the Plan panel's agent chips):
  plan.py status                    {"claude": {"present", "connected", "outdated"}, "codex": {...}}
  plan.py connect claude|codex      add the hooks (backup: <config>.bak-agent-plans)
  plan.py disconnect claude|codex   remove exactly these hooks

Data: $HERDR_APP_HOME (default ~/.config/herdr-app) /data/cfb-plans/<terminal>.json
Debug log of raw hook input: set AGENT_PLANS_DEBUG=1 -> data/cfb-plans/.log/events.jsonl
"""
import contextlib
from datetime import datetime, timedelta
import json
import os
import re
import shutil
import shlex
import subprocess
import sys
import tempfile
import time
from pathlib import Path

try:
    import fcntl
except ImportError:  # Windows: no locking
    fcntl = None

HOME = os.environ.get("HERDR_APP_HOME") or os.path.expanduser("~/.config/herdr-app")
PLANS = os.path.join(HOME, "data", "cfb-plans")
LOG = os.path.join(PLANS, ".log", "events.jsonl")
LOG_KEEP = 200
KEEP_DAYS = 7  # plans not updated for this long are deleted
SELF = os.path.abspath(__file__)

# Every status maps to one of three words.
STATUS = {
    "pending": "pending", "todo": "pending", "open": "pending",
    "in_progress": "in_progress", "doing": "in_progress", "active": "in_progress",
    "completed": "completed", "done": "completed", "complete": "completed",
}


# ---------- storage ----------

def safe_key(address):
    """Terminal address -> file name: letters, digits, "_" and "-" only (can't escape the data folder)."""
    return re.sub(r"[^A-Za-z0-9_-]", "_", address) if address else None


def terminal():
    """The hc terminal address. Without it the agent is not running in Herdr: nowhere to show a plan."""
    return safe_key(os.environ.get("HC_TERMINAL_ID"))


def codex_terminal(data):
    """Resolve Codex's terminal, including when a resumed thread carries an old address."""
    hc = shutil.which("hc") or os.path.expanduser("~/.local/bin/hc")
    def run(*args):
        result = subprocess.run([hc, *args, "--json"], capture_output=True, text=True, timeout=3)
        if result.returncode:
            return None
        return json.loads(result.stdout)

    inherited = os.environ.get("HC_TERMINAL_ID")
    try:
        listing = run("ls")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return safe_key(inherited)
    if listing is None:
        return safe_key(inherited)  # The core may be inaccessible from the hook environment.

    cwd = os.path.realpath(data.get("cwd") or "")
    found = []
    for t in listing.get("terminals", []):
        if "/" in t["address"] or t.get("state") != "live":
            continue
        if t["address"] == inherited:
            if t.get("agent") == "codex":
                return safe_key(inherited)
            info = run("get", inherited) or {}
            fg = info.get("foreground") or {}
            if fg.get("name") == "codex" and os.path.realpath(fg.get("cwd") or "") == cwd:
                return safe_key(inherited)
        if t.get("agent") != "codex":
            continue
        info = run("get", t["address"])
        if not info:  # The terminal can close between ls and get.
            continue
        fg = (info.get("foreground") or {}).get("cwd") or info.get("cwd") or ""
        if os.path.realpath(fg) == cwd:
            found.append(info)
    if len(found) == 1:
        return safe_key(found[0]["address"])
    name = thread_name(data)
    # Title like "⠏ <thread name> | <project>"; the name may be cut short.
    title = lambda t: norm(re.sub(r"^\W+", "", (t.get("title") or "").split(" | ")[0]))
    match = [t for t in found if name and len(title(t)) >= 8 and (name.startswith(title(t)) or title(t).startswith(name))]
    if len(match) != 1:
        # A new thread may have no name yet; the hook runs mid-turn, so the terminal is working.
        match = [t for t in found if "working" in (t.get("status"), as_obj(t.get("status")).get("state"))]
    return safe_key(match[0]["address"]) if len(match) == 1 else None


def thread_name(data):
    """Codex thread name by session id from <CODEX_HOME>/session_index.jsonl (last entry)."""
    tp = data.get("transcript_path") or ""
    home = tp.split(os.sep + "sessions" + os.sep)[0] if os.sep + "sessions" + os.sep in tp else os.path.expanduser("~/.codex")
    name = None
    try:
        with open(os.path.join(home, "session_index.jsonl"), encoding="utf-8") as f:
            for line in f:
                if data.get("session_id", "-") in line:
                    name = json.loads(line).get("thread_name") or name
    except Exception:
        pass
    return norm(name) if name else None


def path_for(key):
    return os.path.join(PLANS, key + ".json")


def load(key):
    try:
        with open(path_for(key), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


@contextlib.contextmanager
def locked():
    """Hooks run in parallel (several TaskCreate per turn): read and write plans one at a time."""
    os.makedirs(PLANS, exist_ok=True)
    with open(os.path.join(PLANS, ".lock"), "a") as f:
        if fcntl:
            fcntl.flock(f, fcntl.LOCK_EX)
        yield


def save(key, plan):
    os.makedirs(PLANS, exist_ok=True)
    plan["terminal"] = key
    plan["updated"] = int(time.time() * 1000)
    if plan.get("app") == "codex" and "steps" in plan:
        plan.setdefault("started", plan["updated"])
        for step in plan["steps"]:
            if step.get("status") == "in_progress":
                step.setdefault("started", plan["updated"])
    # Atomic write: the panel never sees half a file.
    fd, tmp = tempfile.mkstemp(dir=PLANS, prefix=".tmp-")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path_for(key))
    prune()


def prune():
    """Delete plans (and leftover temp files) not updated for KEEP_DAYS: the folder stays small."""
    cutoff = time.time() - KEEP_DAYS * 86400
    for name in os.listdir(PLANS):
        path = os.path.join(PLANS, name)
        try:
            if (name.endswith(".json") or name.startswith(".tmp-")) and os.path.getmtime(path) < cutoff:
                os.remove(path)
        except OSError:
            pass


def debug_log(kind, data):
    if not os.environ.get("AGENT_PLANS_DEBUG"):
        return
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        lines = []
        if os.path.exists(LOG):
            with open(LOG, encoding="utf-8") as f:
                lines = f.readlines()[-(LOG_KEEP - 1):]
        lines.append(json.dumps({"t": int(time.time()), "src": kind, "hc": os.environ.get("HC_TERMINAL_ID"),
                                 "data": data}, ensure_ascii=False) + "\n")
        with open(LOG, "w", encoding="utf-8") as f:
            f.writelines(lines)
    except Exception:
        pass


def as_obj(v):
    """tool_input / tool_response may arrive as a JSON string."""
    if isinstance(v, str):
        try:
            return json.loads(v)
        except Exception:
            return {}
    return v if isinstance(v, (dict, list)) else {}


def emit_context(event, text):
    """Add a hint to the agent's context (Claude and Codex read the same format)."""
    print(json.dumps({"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}}))


def tracking_guidance(app, key):
    """Let the agent decide when its work needs visible steps."""
    native = "update_plan" if app == "codex" else "TaskCreate/TaskUpdate or TodoWrite"
    cmd = f"python3 {shlex.quote(SELF)} --terminal {shlex.quote(key)}"
    return (
        "Whenever you decide to split your work into steps, immediately publish the actual task steps "
        "in Herdr Plan, including for investigation, analysis, planning, debugging, and verification. "
        "If you decide to break down the work later in the turn, publish the steps at that point. "
        "Do not wait for a request to track progress or for implementation approval to track already authorized work. "
        "For a direct answer that needs no workflow, skip creating a plan. "
        f"Use {native} if available and update progress as each step finishes. "
        f"Otherwise run {cmd} set --title '<task>' 'doing:<first step>' 'todo:<next step>', "
        f"then run {cmd} next after each completed step, including the last. "
        "A list written only in the chat will not appear in Herdr."
    )


def reminder(app, steps):
    """Once per plan: the stages as parsed, how to correct them and how to mark progress."""
    cmd = f'python3 "{SELF}"'
    stages = "\n".join(f"{i}. {s['text']}" for i, s in enumerate(steps, 1))
    head = f"Herdr Agent Plans shows this approved plan in the Plan panel as these stages:\n{stages}\n"
    if app == "codex":
        return head + ("If they don't match the plan's stages, call update_plan with the right ones: they replace these. "
                       "Track progress with update_plan using the stage names, and mark a stage completed as soon as "
                       f"it is done, the last one too. If update_plan is unavailable, run: {cmd} next")
    return head + ("If they don't match the plan's stages, replace them: "
                   f'{cmd} set --title "<plan title>" "doing:<first stage>" "todo:<next stage>" ...\n'
                   f"Each time you finish a stage, immediately run: {cmd} next  "
                   "(marks the current stage done and starts the next one). "
                   "This includes the last stage: run it once more when the whole plan is done.")


def finish_last(plan):
    """On Stop: the agent ended its turn with only the last stage open, so it has finished the plan
    and forgot the final `next`. Only for plans the agent marks by hand (todos and tasks carry their
    own statuses; Codex's update_plan replaces the steps). True if the plan changed."""
    plan = plan or {}
    steps = plan.get("steps") or []
    if (plan.get("source") in ("plan-mode", "manual") and steps and steps[-1]["status"] == "in_progress"
            and all(s["status"] == "completed" for s in steps[:-1])):
        steps[-1]["status"] = "completed"
        return True
    return False


# ---------- markdown plan parsing ----------

# Plan sections that are not work stages (English and Russian headings).
SKIP_SECTIONS = ("context", "контекст", "background", "предыстория", "итог", "summary", "вопросы",
                 "questions", "риски", "risks", "ссылки", "links", "notes", "заметки", "overview", "обзор")
SKIP_ANYWHERE = ("context", "контекст", "out of scope", "non-goals", "вне объ", "не входит")
STAGE = re.compile(r"^(этап|шаг|фаза|часть|step|phase|stage|part|milestone)\b|^\d+[.)]?\s", re.I)
VERIFY = re.compile(r"^(проверка|верификация|тест|verification|verify|testing|validation|test plan)", re.I)


def clean(s):
    return re.sub(r"\*\*|`|(?<![\w])_|_(?![\w])", "", s).strip()


def short(item):
    """"**Lead.** details..." -> "Lead"; else up to the end of the sentence or ";", at most 110."""
    m = re.match(r"^\*\*(.+?)\*\*", item)
    if m:
        return clean(m.group(1)).rstrip(".:")
    t = clean(item)
    t = re.split(r"(?<=[.!?])\s|;\s", t, maxsplit=1)[0].rstrip(".")
    return t if len(t) <= 110 else t[:107].rstrip() + "…"


def is_service(head):
    h = head.lower()
    return h.startswith(SKIP_SECTIONS) or any(w in h for w in SKIP_ANYWHERE)


def parse_markdown_plan(text):
    """Title: the first "# ". Stages: "## " sections minus service ones. If none of them is an
    explicit stage ("Step 1", "Phase 2", "3. ..."), a section with "### " subheadings is replaced
    by them (except verification); if any is, only explicit stages and verification stay.
    A stage's points are its top-level list items. No headings: the numbered list.
    Code blocks are skipped."""
    title, sections, numbered, parent, cur, code = "", [], [], None, None, False
    for line in (text or "").splitlines():
        if line.lstrip().startswith(("```", "~~~")):
            code = not code
            continue
        if code:
            continue
        m = re.match(r"^(#{1,3})\s+(.+)", line)
        if m:
            head = m.group(2).strip()
            if len(m.group(1)) == 1:
                title = title or head
            elif len(m.group(1)) == 2 or parent is None:
                parent = cur = {"head": head, "items": [], "kids": []}
                sections.append(cur)
            else:
                cur = {"head": head, "items": []}
                parent["kids"].append(cur)
            continue
        m = re.match(r"^(?:[-*]|\d+[.)])\s+(.+)", line)  # top-level item, not indented
        if m:
            if cur is not None:
                cur["items"].append(m.group(1).strip())
                if cur is not parent:
                    parent["items"].append(m.group(1).strip())
            elif re.match(r"^\d", line):
                numbered.append(m.group(1).strip())
    work = [s for s in sections if not is_service(s["head"])]
    if not any(STAGE.match(s["head"]) for s in work):
        # "## Steps" -> "### 1. ...": stages one level down.
        work = [k for s in work for k in
                ([k for k in s["kids"] if not is_service(k["head"])]
                 if s["kids"] and not VERIFY.match(s["head"]) else [s])]
    if any(STAGE.match(s["head"]) for s in work):
        work = [s for s in work if STAGE.match(s["head"]) or VERIFY.match(s["head"])]
    if work:
        steps = [{"text": clean(s["head"]), "status": "pending", "items": [short(i) for i in s["items"][:12]]}
                 for s in work[:20]]
    else:
        steps = [{"text": short(n), "status": "pending", "items": []} for n in numbered[:20]]
    return clean(title), steps


def plan_from_markdown(key, app, session, text, source):
    """Save the parsed plan with its first stage current; return its steps (empty if none)."""
    title, steps = parse_markdown_plan(text)
    if steps:
        steps[0]["status"] = "in_progress"
        save(key, {"app": app, "session": session, "source": source, "title": title, "steps": steps})
    return steps


def norm(s):
    return re.sub(r"\W+", " ", (s or "").lower()).strip()


# ---------- Codex ----------

PROPOSED = re.compile(r"<proposed_plan>\s*\n(.*?)\n\s*</proposed_plan>", re.S)
# An approved Codex plan starts a new thread with this message and the full plan text.
IMPLEMENT = "A previous agent produced the plan below"


def codex_needs_terminal(data):
    """Look up the terminal only for events that may write something: Stop with a plan in it,
    or while some Codex plan waits for its last stage to be finished."""
    if data.get("hook_event_name") == "Stop":
        return bool(PROPOSED.search(data.get("last_assistant_message") or "")) or any(
            p.get("app") == "codex" and (finish_last(p) or (
                p.get("source") == "delegation" and any(s["status"] != "completed" for s in p["steps"])))
            for p in all_plans())
    return True


def all_plans():
    try:
        names = [n for n in os.listdir(PLANS) if n.endswith(".json") and not n.startswith(".")]
    except OSError:
        return []
    return [p for p in (load(n[:-5]) for n in names) if isinstance(p, dict)]


# ---------- subagents ----------

SUBAGENT_EVENTS = {"SubagentStart": "working", "SubagentStop": "reported"}
SUBAGENT_FILE = ".subagents-"
# A Claude sub-agent that never reports SubagentStart (e.g. web-fetch) stays "dispatched";
# after this long with no news it counts as finished. Readers (main.js, ProjectHub live.rb) use the same rule.
DISPATCH_TIMEOUT_MS = 10 * 60 * 1000


def display_text(value, limit):
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def subagent_log(key, app, session):
    previous = load(SUBAGENT_FILE + key) or {}
    if previous.get("session") == session and previous.get("app") == app:
        return previous
    return {"app": app, "session": session, "subagents": {}}


def active_parent_stage(key, history):
    plan = load(key) or {}
    if plan.get("app") not in ("agent", history["app"]) or plan.get("session") not in (None, history["session"]):
        return None
    active = [s for s in plan.get("steps", []) if s.get("status") == "in_progress"
              and not re.match(r"^\s*[└├─\s]*\[(?:子代理|Subagent)\]", s.get("text", ""), re.I)]
    if len(active) == 1:
        return {"id": active[0].get("id"), "text": active[0]["text"]}
    return None


def save_subagents(key, history, changes):
    if not changes:
        return
    now = int(time.time() * 1000)
    rows = history["subagents"]
    for row in rows.values():
        if row.get("status") == "dispatched" and now - row.get("updated", now) > DISPATCH_TIMEOUT_MS:
            row["status"] = "reported"
            row["timed_out"] = True
    for agent_id, fields in changes.items():
        row = rows.setdefault(agent_id, {})
        if not row:
            row["started"] = now
            if fields.get("parent_agent_id") is None and "stage" not in fields:
                stage = active_parent_stage(key, history)
                if stage:
                    row["stage"] = stage
        row.update(fields, updated=now)
    history["subagents"] = dict(sorted(rows.items(), key=lambda pair: pair[1]["updated"], reverse=True)[:40])
    save(SUBAGENT_FILE + key, history)


def child_step_list(raw_steps, text_key):
    if not isinstance(raw_steps, list):
        return []
    result = []
    for raw in raw_steps:
        if not isinstance(raw, dict):
            continue
        value = raw.get(text_key)
        text = value.strip() if isinstance(value, str) else ""
        status = STATUS.get(raw.get("status"))
        if text and status:
            result.append({"text": text, "status": status})
    return result


def native_subagent_hook(data, key, app):
    event = data.get("hook_event_name")
    session = data.get("session_id")
    agent_id = data.get("agent_id")
    previous = load(SUBAGENT_FILE + key) or {}
    history = subagent_log(key, app, session)
    rows = history["subagents"]
    if event == "UserPromptSubmit" and previous and not agent_id and history != previous:
        os.unlink(path_for(SUBAGENT_FILE + key))
        return False
    if event in SUBAGENT_EVENTS:
        if session and agent_id:
            if event == "SubagentStop" and previous and history != previous:
                return True  # A report from a conversation left in the background.
            fields = {"status": SUBAGENT_EVENTS[event]}
            parent_id = data.get("parent_agent_id")
            if isinstance(parent_id, str) and parent_id != agent_id and parent_id != session:
                fields["parent_agent_id"] = parent_id
            if data.get("agent_type") and not rows.get(agent_id, {}).get("name"):
                fields["name"] = display_text(data["agent_type"], 80)
            if event == "SubagentStart":
                fields["step"] = ""
            save_subagents(key, history, {agent_id: fields})
        return True
    if app == "claude-code" and agent_id and event in ("TaskCreated", "TaskCompleted"):
        return True  # An individual child task event is not a full child list.
    if event != "PostToolUse" or not session:
        return False
    tool = data.get("tool_name")
    inp = as_obj(data.get("tool_input"))
    if tool in ("Agent", "Task", "spawn_agent"):
        response = as_obj(data.get("tool_response"))
        child = find_key(response, "agent_id") or find_key(response, "agentId")
        if child:
            fields = {}
            if agent_id in rows and agent_id != child:
                fields["parent_agent_id"] = agent_id
            name = display_text(find_key(response, "nickname"), 80)
            task = display_text(inp.get("description") or inp.get("message") or inp.get("prompt"), 180)
            if name:
                fields["name"] = name
            if task:
                fields["task"] = task
            if response.get("status") == "completed":
                # A foreground run returns its result here: the child is done even if it sent no Stop.
                if rows.get(child, {}).get("status") in (None, "dispatched", "working"):
                    fields["status"] = "reported"
            elif child not in rows:
                fields["status"] = "dispatched"
            save_subagents(key, history, {child: fields})
        return True
    child = agent_id if agent_id in rows else session
    if tool == "update_plan" and child in previous.get("subagents", {}):
        # Codex can report a child plan under the child's own session ID.
        record_child_steps(key, previous, child, inp.get("plan"), "step")
        return True
    if agent_id and tool in ("TodoWrite", "TaskCreate", "TaskUpdate"):
        if tool == "TodoWrite" and (agent_id in rows or (app == "claude-code" and history == previous)):
            record_child_steps(key, history, agent_id, inp.get("todos"), "content")
        return True
    return False


def record_child_steps(key, history, agent_id, raw_steps, text_key, parent_id=None):
    if isinstance(raw_steps, list):
        steps = child_step_list(raw_steps, text_key)
        current = next((s["text"] for s in steps if s["status"] == "in_progress"), "")
        fields = {"steps": steps, "step": current}
        if agent_id not in history["subagents"]:
            fields["status"] = "working"
        if parent_id:
            fields["parent_agent_id"] = parent_id
        save_subagents(key, history, {agent_id: fields})


def from_codex(data, key):
    event = data.get("hook_event_name")
    session = data.get("session_id")
    if codex_child_plan(data, key):
        return
    if event in SUBAGENT_EVENTS:
        data = codex_subagent_parent(data, key)
    if native_subagent_hook(data, key, "codex"):
        if event in SUBAGENT_EVENTS:
            update_codex_delegation(data, key)
        if event == "SubagentStop":
            print("{}")
        return

    if event == "Stop":
        # Codex Plan Mode returns the plan to approve as a <proposed_plan> block in its last message.
        m = PROPOSED.findall(data.get("last_assistant_message") or "")
        if m:
            plan_from_markdown(key, "codex", session, m[-1], "plan-mode")
        else:
            plan = load(key)
            if plan and plan.get("session") == session and plan.get("source") == "delegation":
                update_codex_delegation(data, key)
                print("{}")
            elif plan and plan.get("app") == "codex" and plan.get("session") == session and finish_last(plan):
                save(key, plan)
        return

    if event == "UserPromptSubmit":
        prompt = data.get("prompt") or ""
        plan = load(key) or {}
        if plan.get("app") == "codex" and plan.get("session") != session:
            os.unlink(path_for(key))
        guidance = tracking_guidance("codex", key) + (
            "\n\nFor local files or media the user wants to preview in Herdr, return the original absolute "
            "path on its own display line, prefixed by the file-type icon and with the path in inline "
            "backticks (for example, 🏞️  `/absolute/path/image.png`). Let the user Cmd-click the "
            "path to open Herdr's split preview. Do not embed or attach the media, emit a Markdown link "
            "for that preview path, or open the preview yourself. You may still inspect files as needed "
            "to complete the work."
        )
        if IMPLEMENT in prompt[:400]:
            # Thread that implements an approved plan: the plan is in the message itself.
            plan_from_markdown(key, "codex", session, prompt, "plan-mode")
        # First prompt after the plan: remind once how to mark stages.
        # The plan is keyed by terminal: Codex starts a new thread with a new id to implement it.
        plan = load(key)
        if (plan and plan.get("app") == "codex"
                and plan.get("source") == "plan-mode" and not plan.get("reminded")
                and any(s["status"] != "completed" for s in plan["steps"])):
            plan["reminded"] = True
            save(key, plan)
            guidance += "\n\n" + reminder("codex", plan["steps"])
        emit_context("UserPromptSubmit", guidance)
        return

    if data.get("tool_name") == "update_plan":
        inp = as_obj(data.get("tool_input"))
        new = [{"text": s.get("step", ""), "status": STATUS.get(s.get("status"), "pending")}
               for s in inp.get("plan", []) if isinstance(s, dict)]
        if not new:
            return
        old = load(key) or {}
        same_session = old.get("app") == "codex" and old.get("session") == session
        if same_session and old.get("source") != "delegation" and old.get("steps"):
            # Stages match the Plan Mode plan: copy statuses only, keep the points.
            by_name = {norm(s["text"]): s for s in old["steps"]}
            if all(norm(s["text"]) in by_name for s in new):
                for s in new:
                    by_name[norm(s["text"])]["status"] = s["status"]
                save(key, old)
                return
        save(key, {"app": "codex", "session": session, "source": "update_plan",
                   "title": old.get("title", "") if same_session and old.get("source") != "delegation" else "",
                   "note": inp.get("explanation") or "", "steps": new})


def codex_thread_metadata(path):
    if not path:
        return {}
    try:
        with Path(path).open(encoding="utf-8") as transcript:
            record = json.loads(transcript.readline(262144))
        if record.get("type") == "session_meta":
            return record.get("payload") or {}
    except (OSError, ValueError, TypeError):
        pass
    return {}


def codex_child_plan(data, key):
    """Route child-originated plan events even if its start event is missing."""
    event = data.get("hook_event_name")
    if event not in ("Stop", "UserPromptSubmit") and data.get("tool_name") != "update_plan":
        return False
    session = data.get("session_id")
    history = load(SUBAGENT_FILE + key) or {}
    known_child = history.get("app") == "codex" and session in history.get("subagents", {})
    meta = codex_thread_metadata(data.get("transcript_path"))
    if not known_child and (meta.get("id") != session or meta.get("thread_source") != "subagent"):
        return False
    if data.get("tool_name") == "update_plan":
        parent_id = codex_spawn_metadata(meta).get("parent_thread_id")
        root_session = history.get("session") if history.get("app") == "codex" else None
        if not root_session:
            plan = load(key) or {}
            if plan.get("app") == "codex":
                root_session = plan.get("session")
                if root_session:
                    history = subagent_log(key, "codex", root_session)
        inp = as_obj(data.get("tool_input"))
        nested = parent_id in history.get("subagents", {})
        if known_child or nested or (root_session and parent_id == root_session):
            record_child_steps(key, history, session, inp.get("plan"), "step", parent_id if nested else None)
    if event == "Stop":
        print("{}")
    return True


def codex_spawn_metadata(meta):
    source = as_obj(meta.get("source"))
    return as_obj(as_obj(source.get("subagent")).get("thread_spawn"))


def unix_millis(value):
    try:
        return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
    except (AttributeError, ValueError, OverflowError):
        return 0


def codex_child_progress(path, child_id):
    """Read recent child-owned events. A fork also contains inherited parent events."""
    status, updated, steps = "working", 0, None
    first_turn = child_id.replace("-", "")[:12]
    current_turn = None
    try:
        with path.open("rb") as transcript:
            offset = max(0, path.stat().st_size - 524288)
            transcript.seek(offset)
            if offset:
                transcript.readline()
            for line in transcript:
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                payload = record.get("payload") or {}
                event = payload.get("type")
                if record.get("type") == "event_msg" and event in ("task_started", "task_complete", "turn_aborted"):
                    turn = payload.get("turn_id")
                    if not isinstance(turn, str) or turn.replace("-", "")[:12] < first_turn:
                        continue
                    if event == "task_started":
                        current_turn = turn
                    status = {"task_started": "working", "task_complete": "reported", "turn_aborted": "closed"}[event]
                    updated = unix_millis(record.get("timestamp"))
                if current_turn and event == "function_call" and payload.get("name") == "update_plan":
                    arguments = as_obj(payload.get("arguments"))
                    if isinstance(arguments, dict) and isinstance(arguments.get("plan"), list):
                        steps = child_step_list(arguments["plan"], "step")
    except OSError:
        pass
    return status, updated, steps


def codex_transcript_children(plan):
    """Find only descendants of this Plan's Codex conversation created since it began."""
    directory = Path(CODEX_HOME) / "sessions"
    start = plan["started"]
    candidates = {}
    day = datetime.fromtimestamp(start / 1000).date()
    today = datetime.now().date()
    day = max(day, today - timedelta(days=KEEP_DAYS))
    while day <= today:
        folder = directory / day.strftime("%Y/%m/%d")
        for path in folder.glob("rollout-*.jsonl"):
            try:
                if path.stat().st_mtime * 1000 < start:
                    continue
            except OSError:
                continue
            meta = codex_thread_metadata(path)
            child_id = meta.get("id")
            if meta.get("thread_source") != "subagent" or not isinstance(child_id, str):
                continue
            created = unix_millis(meta.get("timestamp"))
            parent_id = codex_spawn_metadata(meta).get("parent_thread_id")
            if created >= start and isinstance(parent_id, str):
                candidates[child_id] = (parent_id, created, path, meta)
        day += timedelta(days=1)

    root = plan["session"]
    connected = [root]
    seen = {root}
    for parent in connected:
        for child, (parent_id, created, path, meta) in candidates.items():
            if parent_id != parent or child in seen:
                continue
            seen.add(child)
            connected.append(child)
            status, updated, steps = codex_child_progress(path, child)
            yield child, parent, created, status, updated, steps, meta


def sync_codex_subagents(key):
    plan = load(key) or {}
    if plan.get("app") != "codex" or not plan.get("session") or not plan.get("started"):
        return
    children = list(codex_transcript_children(plan))
    if not children:
        return
    with locked():
        live = load(key) or {}
        if live.get("session") != plan["session"] or live.get("started") != plan["started"]:
            return
        history = subagent_log(key, "codex", plan["session"])
        changes = {}
        for child, parent, created, status, observed, steps, meta in children:
            existing = history["subagents"].get(child, {})
            fields = {"started": created}
            if not existing or observed > existing.get("updated", 0):
                fields["status"] = status
            if not existing.get("name") or existing.get("name") == "default":
                fields["name"] = display_text(meta.get("agent_nickname"), 80)
            if not existing.get("task"):
                path = display_text(meta.get("agent_path"), 300)
                fields["task"] = path.rsplit("/", 1)[-1]
            if parent != plan["session"]:
                fields["parent_agent_id"] = parent
            elif not existing.get("stage"):
                started = [s for s in live.get("steps", []) if s.get("started", created + 1) <= created]
                if started:
                    stage = max(started, key=lambda s: s["started"])
                    fields["stage"] = {"id": stage.get("id"), "text": stage["text"]}
                else:
                    fields["stage"] = None
            if steps is not None and ("steps" not in existing or observed > existing.get("updated", 0)):
                fields["steps"] = steps
            if any(existing.get(field) != value for field, value in fields.items()):
                changes[child] = fields
        save_subagents(key, history, changes)


def codex_subagent_parent(data, key):
    """Nested Codex lifecycle events can carry the immediate parent's session."""
    history = load(SUBAGENT_FILE + key) or {}
    session = data.get("session_id")
    if history.get("app") == "codex" and session in history.get("subagents", {}):
        return {**data, "session_id": history["session"], "parent_agent_id": session}
    return data


def update_codex_delegation(data, key):
    """Keep a minimal activity plan for a Codex turn that only emits delegation events."""
    session = data.get("session_id")
    event = data.get("hook_event_name")
    history = load(SUBAGENT_FILE + key) or {}
    if not session or history.get("app") != "codex" or history.get("session") != session:
        return
    rows = history["subagents"]
    child = data.get("agent_id")
    if event in SUBAGENT_EVENTS and isinstance(child, str) and child in rows:
        transcript = data.get("agent_transcript_path")
        parent_path = data.get("transcript_path")
        if not transcript and parent_path and re.fullmatch(r"[0-9a-f-]{36}", child):
            transcript = next(Path(parent_path).parent.glob(f"rollout-*-{child}.jsonl"), None)
        meta = codex_thread_metadata(transcript)
        if meta.get("id") == child and meta.get("thread_source") == "subagent":
            path = meta.get("agent_path")
            task = display_text(path.rsplit("/", 1)[-1], 80) if isinstance(path, str) else ""
            name = display_text(meta.get("agent_nickname"), 80)
            fields = {}
            parent_id = codex_spawn_metadata(meta).get("parent_thread_id")
            if parent_id and parent_id != session and parent_id != child:
                fields["parent_agent_id"] = parent_id
            if name:
                fields["name"] = name
            if task and not rows[child].get("task"):
                fields["task"] = task
            save_subagents(key, history, {child: fields} if fields else {})
    if rows.get(child, {}).get("parent_agent_id"):
        return  # A grandchild does not advance or restart the root plan.

    plan = load(key) or {}
    turn = data.get("turn_id")
    same_session = plan.get("session") == session
    existing = same_session and plan.get("source") == "delegation"
    if plan.get("steps") and not existing:
        return  # Explicit stages always take precedence.
    if not existing and event != "SubagentStart":
        return
    if existing and turn and plan.get("turn") and turn != plan["turn"] and event != "SubagentStart":
        return
    if existing and plan["steps"][-1]["status"] == "completed" and event != "SubagentStart":
        return
    if child in rows and event == "SubagentStart":
        save_subagents(key, history, {child: {"turn": turn}})
    active = [row for row in rows.values() if row.get("turn") == turn]
    waiting = not active or any(row["status"] != "reported" for row in active)
    replied = event == "Stop" and bool(data.get("last_assistant_message")) and not waiting
    stages = [
        {"text": "等待子代理回報", "status": "in_progress" if waiting else "completed"},
        {"text": "彙整與回覆", "status": "pending" if waiting else "completed" if replied else "in_progress"},
    ]
    if plan.get("steps") != stages:
        save(key, {"app": "codex", "session": session, "turn": turn, "source": "delegation",
                   "title": "子代理協作", "steps": stages})
    if child in rows and event == "SubagentStart" and not rows[child].get("stage") and not rows[child].get("parent_agent_id"):
        save_subagents(key, history, {child: {"stage": {"id": None, "text": stages[0]["text"]}}})


# ---------- Claude Code ----------

def from_claude(data, key):
    event = data.get("hook_event_name")
    if native_subagent_hook(data, key, "claude-code"):
        return
    if event == "UserPromptSubmit":
        emit_context("UserPromptSubmit", tracking_guidance("claude", key))
        return
    tool = data.get("tool_name")
    session = data.get("session_id")
    inp = as_obj(data.get("tool_input"))
    resp = as_obj(data.get("tool_response"))
    old = load(key) or {}
    if old.get("session") != session:
        old = {}  # new session in the same terminal: start the plan over

    if event == "Stop":
        if finish_last(old):
            save(key, old)
        return

    if tool == "ExitPlanMode":
        # Approved plan: markdown in tool_input.plan, else the file at planFilePath.
        text = inp.get("plan") or ""
        path = inp.get("planFilePath") or find_key(resp, "planFilePath") or find_key(resp, "filePath")
        if not text and path and str(path).endswith(".md"):
            try:
                with open(path, encoding="utf-8") as f:
                    text = f.read()
            except Exception:
                pass
        steps = plan_from_markdown(key, "claude-code", session, text, "plan-mode")
        if steps:
            emit_context("PostToolUse", reminder("claude", steps))
        return

    if tool == "TodoWrite":
        steps = [{"text": t.get("content", ""), "status": STATUS.get(t.get("status"), "pending"),
                  "active": t.get("activeForm")} for t in inp.get("todos", []) if isinstance(t, dict)]
        save(key, {"app": "claude-code", "session": session, "source": "todos",
                   "title": old.get("title", ""), "steps": steps})
        return

    # Task tools: TaskCreate / TaskUpdate and the TaskCreated / TaskCompleted events.
    if old.get("source") not in (None, "tasks"):
        old = {"title": old.get("title", "")}  # don't mix tasks with a plan-mode plan
    tasks = old.get("tasks", {})
    if tool == "TaskCreate" or event == "TaskCreated":
        text = inp.get("subject") or data.get("task_subject") or ""
        tid = find_id(resp) or data.get("task_id")
        if not tid:
            # One task can arrive twice (event and PostToolUse): without an id, merge by text.
            tid = next((k for k, v in tasks.items() if v.get("text") == text), None) \
                or max([int(k) for k in tasks if k.isdigit()] or [0]) + 1
        tid = str(tid)
        prev = tasks.get(tid, {})
        tasks[tid] = {"text": text or prev.get("text", ""), "status": prev.get("status", "pending"),
                      "active": inp.get("activeForm") or prev.get("active")}
    elif tool == "TaskUpdate" or event == "TaskCompleted":
        tid = str(inp.get("taskId") or inp.get("task_id") or data.get("task_id") or "")
        if not tid:
            return
        t = tasks.setdefault(tid, {"text": "", "status": "pending"})
        status = "completed" if event == "TaskCompleted" else inp.get("status")
        if status == "deleted":
            tasks.pop(tid, None)
        else:
            if status:
                t["status"] = STATUS.get(status, t["status"])
            for src, dst in (("subject", "text"), ("activeForm", "active")):
                if inp.get(src):
                    t[dst] = inp[src]
            if data.get("task_subject") and not t["text"]:
                t["text"] = data["task_subject"]
    else:
        return
    order = sorted(tasks, key=lambda k: (not k.isdigit(), int(k) if k.isdigit() else 0, k))
    save(key, {"app": "claude-code", "session": session, "source": "tasks", "title": old.get("title", ""),
               "tasks": tasks, "steps": [dict(tasks[k], id=k) for k in order]})


def find_key(obj, name):
    if isinstance(obj, dict):
        if isinstance(obj.get(name), str):
            return obj[name]
        obj = list(obj.values())
    if isinstance(obj, list):
        for v in obj:
            r = find_key(v, name)
            if r:
                return r
    return None


def find_id(obj):
    """Id of the created task in the tool response (the format is undocumented)."""
    if isinstance(obj, dict):
        for k in ("taskId", "task_id", "id"):
            if isinstance(obj.get(k), (str, int)) and str(obj[k]).strip():
                return obj[k]
        for v in obj.values():
            r = find_id(v)
            if r:
                return r
    return None


AGY_STATUS = {
    "pending": "pending",
    "in_progress": "in_progress",
    "done": "completed",
    "completed": "completed",
    "skipped": "completed",
    "failed": "pending",
}


AGY_CONV_ID_RE = re.compile(r'"conversationId"\s*:\s*"([0-9a-f-]{36})"', re.I)


def agy_steps(raw_steps):
    if not isinstance(raw_steps, list):
        return []
    steps = []
    for s in raw_steps:
        if not isinstance(s, dict):
            continue
        text = (s.get("title") or s.get("step") or s.get("text") or "").strip()
        if not text:
            continue
        st = AGY_STATUS.get(str(s.get("status") or "pending").lower(), "pending")
        steps.append({"text": text, "status": st})
    return steps


def agy_subagent_specs(args):
    if not isinstance(args, dict):
        return []
    specs = args.get("Subagents")
    if isinstance(specs, list):
        return [spec for spec in specs if isinstance(spec, dict)]
    if any(args.get(k) for k in ("Role", "TypeName", "Prompt")):
        return [args]
    return []


def agy_child_id_from_transcript(transcript_path, step_idx, exclude_ids):
    """Extract spawned subagent conversationId from AGY transcript.jsonl."""
    if not transcript_path:
        return None
    for attempt in range(4):
        try:
            with open(transcript_path, encoding="utf-8") as f:
                lines = f.readlines()
        except OSError:
            lines = []
        exact = None
        fallback = []
        for line in lines:
            if "conversationId" not in line:
                continue
            try:
                entry = json.loads(line)
            except Exception:
                continue
            content = entry.get("content")
            if not isinstance(content, str):
                continue
            m = AGY_CONV_ID_RE.search(content)
            if not m:
                continue
            cid = m.group(1)
            if cid in exclude_ids:
                continue
            if step_idx is not None and entry.get("step_index") == step_idx:
                exact = cid
                break
            if step_idx is None or (isinstance(entry.get("step_index"), int) and entry["step_index"] >= step_idx):
                fallback.append(cid)
        if exact:
            return exact
        if fallback:
            return fallback[-1]
        if attempt < 3:
            time.sleep(0.05)
    return None


def agy_is_spawned_by(parent_session, child_session, transcript_path):
    """Guard against a fast subagent calling update_steps before parent PostToolUse is saved."""
    if not (parent_session and child_session and transcript_path) or parent_session == child_session:
        return False
    p = Path(transcript_path)
    # Typical layout: .../<brain>/<conversationId>/.system_generated/logs/transcript.jsonl
    try:
        idx = p.parts.index(child_session)
    except ValueError:
        return False
    parent_transcript = Path(*p.parts[:idx], parent_session, *p.parts[idx + 1:])
    try:
        text = parent_transcript.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return False
    return child_session in text


def from_agy(data, key):
    event = data.get("hookEventName") or data.get("hook_event_name") or ""
    session = data.get("conversationId") or data.get("session_id")
    transcript_path = data.get("transcriptPath") or data.get("transcript_path")
    previous = load(SUBAGENT_FILE + key) or {}
    is_known_child = (
        bool(session)
        and previous.get("app") == "antigravity"
        and session in previous.get("subagents", {})
    )
    if event == "PostToolUse":
        tc = as_obj(data.get("toolCall"))
        args = as_obj(tc.get("args"))
        if tc.get("name") == "invoke_subagent":
            specs = agy_subagent_specs(args)
            if not (session and specs):
                return
            if is_known_child:
                history = previous
                parent_id = session
            else:
                history = subagent_log(key, "antigravity", session)
                parent_id = None
            call_id = tc.get("id")
            step_idx = data.get("stepIdx")
            exclude_ids = {session, *history.get("subagents", {}).keys()}
            changes = {}
            if is_known_child and history["subagents"].get(session, {}).get("status") == "dispatched":
                changes[session] = {"status": "working"}
            for i, spec in enumerate(specs):
                child_id = None
                if len(specs) == 1:
                    for field in ("toolResult", "toolResponse", "response", "output", "result"):
                        raw = data.get(field)
                        if isinstance(raw, str):
                            m = AGY_CONV_ID_RE.search(raw)
                            if m and m.group(1) not in exclude_ids:
                                child_id = m.group(1)
                                break
                        elif isinstance(raw, dict):
                            found = find_key(raw, "conversationId")
                            if isinstance(found, str) and found not in exclude_ids:
                                child_id = found
                                break
                    if not child_id:
                        child_id = agy_child_id_from_transcript(transcript_path, step_idx, exclude_ids)
                if not child_id:
                    child_id = f"{call_id}:{i}" if call_id else None
                if not child_id or child_id == session:
                    continue
                exclude_ids.add(child_id)
                role = display_text(spec.get("Role"), 80)
                type_name = display_text(spec.get("TypeName"), 80)
                prompt = display_text(spec.get("Prompt"), 180)
                fields = {
                    "name": role or type_name,
                    "task": role or prompt or type_name,
                    "status": "dispatch_failed" if data.get("error") else "dispatched",
                }
                if parent_id and parent_id != child_id:
                    fields["parent_agent_id"] = parent_id
                changes[child_id] = fields
            save_subagents(key, history, changes)
            return
        steps = agy_steps(args.get("steps"))
        if not steps:
            return
        old = load(key) or {}
        if is_known_child:
            current = next((s["text"] for s in steps if s["status"] == "in_progress"), "")
            save_subagents(key, previous, {session: {"steps": steps, "step": current, "status": "working"}})
            return
        if (
            old.get("app") == "antigravity"
            and old.get("session")
            and old.get("session") != session
            and agy_is_spawned_by(old.get("session"), session, transcript_path)
        ):
            history = subagent_log(key, "antigravity", old["session"])
            current = next((s["text"] for s in steps if s["status"] == "in_progress"), "")
            save_subagents(key, history, {session: {"steps": steps, "step": current, "status": "working"}})
            return
        title = old.get("title", "") if old.get("session") == session else ""
        save(key, {"app": "antigravity", "session": session, "source": "update_steps",
                   "title": title, "steps": steps})
        return
    if event == "Stop":
        if is_known_child:
            save_subagents(key, previous, {session: {"status": "reported", "step": ""}})
        return


# ---------- connecting hooks ----------

HOOK_CMD = ('P="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/cfb-plans/hook/plan.py"; '
            '[ -f "$P" ] && python3 "$P" %s || true')
MARK = "cfb-plans/hook/plan.py"
CLAUDE_CFG = os.path.expanduser("~/.claude/settings.json")
CODEX_HOME = os.environ.get("CODEX_HOME") or os.path.expanduser("~/.codex")
CODEX_CFG = os.path.join(CODEX_HOME, "config.toml")
CODEX_BEGIN, CODEX_END = "# >>> cfb-plans (Herdr Agent Plans)", "# <<< cfb-plans"
AGY_HOME = os.path.expanduser("~/.gemini")
AGY_CFG = os.path.join(AGY_HOME, "config", "hooks.json")
AGY_HOOK_NAME = "cfb-plans"
CLAUDE_EVENTS = {"PostToolUse": "^(ExitPlanMode|TodoWrite|TaskCreate|TaskUpdate|Agent|Task)$",
                 "TaskCreated": None, "TaskCompleted": None, "Stop": None, "UserPromptSubmit": None,
                 "SubagentStart": None, "SubagentStop": None}
CODEX_EVENTS = {"Stop": None, "UserPromptSubmit": None, "PostToolUse": "^(update_plan|spawn_agent)$",
                "SubagentStart": None, "SubagentStop": None}


def read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return ""


def write_with_backup(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if os.path.exists(path) and not os.path.exists(path + ".bak-agent-plans"):
        shutil.copy2(path, path + ".bak-agent-plans")
    real = os.path.realpath(path)  # a symlinked config (dotfiles) stays a symlink
    tmp = real + ".tmp-agent-plans"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, real)


def agy_block():
    """Our named hook entry in ~/.gemini/config/hooks.json."""
    cmd = HOOK_CMD % "agy"
    return {
        "enabled": True,
        "PostToolUse": [
            {
                "matcher": "^(update_steps|invoke_subagent)$",
                "hooks": [{"type": "command", "command": cmd, "timeout": 5}],
            }
        ],
        "Stop": [{"type": "command", "command": cmd, "timeout": 5}],
    }


def agy_outdated(text):
    try:
        cfg = json.loads(text) if text.strip() else {}
    except Exception:
        return False
    return cfg.get(AGY_HOOK_NAME) != agy_block()


def agy_set(on):
    text = read(AGY_CFG)
    cfg = json.loads(text) if text.strip() else {}
    if on:
        cfg[AGY_HOOK_NAME] = agy_block()
    else:
        cfg.pop(AGY_HOOK_NAME, None)
    write_with_backup(AGY_CFG, json.dumps(cfg, ensure_ascii=False, indent=2) + "\n")


def hook_status():
    claude, codex, agy = read(CLAUDE_CFG), read(CODEX_CFG), read(AGY_CFG)
    return {
        "claude": {"present": os.path.isdir(os.path.dirname(CLAUDE_CFG)), "connected": MARK in claude,
                   "outdated": MARK in claude and claude_outdated(claude)},
        "codex": {"present": os.path.isdir(CODEX_HOME), "connected": MARK in codex,
                  "outdated": MARK in codex and codex_split(codex)[0] != codex_block()},
        "agy": {"present": os.path.isdir(AGY_HOME), "connected": MARK in agy,
                "outdated": MARK in agy and agy_outdated(agy)},
    }


def claude_groups():
    """Our hook groups by event, as connect writes them."""
    groups = {}
    for event, matcher in CLAUDE_EVENTS.items():
        group = {"hooks": [{"type": "command", "command": HOOK_CMD % "claude", "timeout": 5}]}
        groups[event] = [{"matcher": matcher, **group} if matcher else group]
    return groups


def claude_outdated(text):
    """Connected by an older version: our groups differ from what connect writes now."""
    try:
        hooks = json.loads(text).get("hooks", {})
    except Exception:
        return False
    ours = {e: [g for g in gs if MARK in json.dumps(g)] for e, gs in hooks.items()}
    return {e: gs for e, gs in ours.items() if gs} != claude_groups()


OUR_TABLE = re.compile(r"^\[\[hooks\.\w+(\.hooks)?\]\]$")


def codex_split(text):
    """(our block, the rest of the config). Codex rewrites config.toml itself and may put its own
    tables (hooks.state, mcp_servers...) before our end marker: our block ends at the first table
    that isn't one of our hook tables, so those stay in the rest."""
    ours, rest, inside = [], [], False
    for line in text.split("\n"):
        s = line.strip()
        if s == CODEX_BEGIN:
            inside = True
        elif inside and (s == CODEX_END or s.startswith("[") and not OUR_TABLE.match(s)):
            inside = False
            if s == CODEX_END:
                ours.append(line)
                continue
        (ours if inside else rest).append(line)
    if ours and ours[-1].strip() != CODEX_END:
        while ours and not ours[-1].strip():
            ours.pop()
        ours.append(CODEX_END)  # end marker moved by Codex: compare as if in place
    rest = re.sub(r"\n{3,}", "\n\n", "\n".join(l for l in rest if l.strip() != CODEX_END))
    return "\n".join(ours), rest


def codex_block():
    cmd = HOOK_CMD % "codex"
    block = [CODEX_BEGIN]
    for event, matcher in CODEX_EVENTS.items():
        block += [f"[[hooks.{event}]]"] + ([f'matcher = "{matcher}"'] if matcher else [])
        block += [f"[[hooks.{event}.hooks]]", 'type = "command"', f"command = '{cmd}'", "timeout = 5", ""]
    block[-1] = CODEX_END
    return "\n".join(block)


def claude_set(on):
    text = read(CLAUDE_CFG)
    cfg = json.loads(text) if text.strip() else {}
    hooks = cfg.setdefault("hooks", {})
    # Remove our entries first (if any); leave everyone else's alone.
    for event in list(hooks):
        groups = [g for g in hooks[event] if MARK not in json.dumps(g)]
        if groups:
            hooks[event] = groups
        else:
            del hooks[event]
    if on:
        for event, groups in claude_groups().items():
            hooks.setdefault(event, []).extend(groups)
    if not hooks:
        del cfg["hooks"]
    write_with_backup(CLAUDE_CFG, json.dumps(cfg, ensure_ascii=False, indent=2) + "\n")


def codex_set(on):
    text = read(CODEX_CFG)
    # Only our hook tables go; the rest of the config stays as is (see codex_split).
    text = codex_split(text)[1]
    if on:
        text = text.rstrip("\n") + "\n\n" + codex_block() + "\n"
        try:
            import tomllib  # Python 3.11+: never write a config Codex cannot read
            tomllib.loads(text)
        except ImportError:
            pass
    write_with_backup(CODEX_CFG, text)


# ---------- CLI ----------

def cli(argv):
    key = terminal()
    if argv[:1] == ["--terminal"] and len(argv) > 1:  # the Plan panel names the terminal
        key, argv = safe_key(argv[1]), argv[2:]
    cmd = argv[0] if argv else ""
    if cmd in ("", "-h", "--help", "help"):
        print(__doc__)
        return
    if cmd == "status":
        print(json.dumps(hook_status()))
        return
    if cmd in ("connect", "disconnect") and len(argv) == 2 and argv[1] in ("claude", "codex", "agy"):
        setters = {"claude": (claude_set, CLAUDE_CFG), "codex": (codex_set, CODEX_CFG), "agy": (agy_set, AGY_CFG)}
        fn, cfg_path = setters[argv[1]]
        try:
            fn(cmd == "connect")
        except Exception as e:  # e.g. a broken settings.json: leave the config alone
            print(json.dumps({**hook_status(), "error": f"{cfg_path}: {e}"}))
            sys.exit(1)
        print(json.dumps(hook_status()))
        return
    if not key:
        sys.exit("cfb-plans: HC_TERMINAL_ID is not set; run this inside a Herdr terminal")
    if cmd == "codex-sync":
        sync_codex_subagents(key)
        return
    with locked():
        edit_plan(cmd, argv, key)


def edit_plan(cmd, argv, key):
    if cmd == "clear":
        for file_key in (key, SUBAGENT_FILE + key):
            try:
                os.remove(path_for(file_key))
            except FileNotFoundError:
                pass
        return
    if cmd == "show":
        print(json.dumps(load(key), ensure_ascii=False, indent=1))
        return
    if cmd == "set":
        title, steps, rest = "", [], argv[1:]
        while rest:
            a = rest.pop(0)
            if a == "--title" and rest:
                title = rest.pop(0)
                continue
            st, sep, text = a.partition(":")
            if not sep or st.strip() not in STATUS:
                st, text = "todo", a
            steps.append({"text": text.strip(), "status": STATUS[st.strip()], "items": []})
        old = load(key) or {}
        codex_session = os.environ.get("CODEX_THREAD_ID") if terminal() == key else None
        save(key, {"app": "codex" if codex_session else old.get("app") or "agent",
                   "session": codex_session or old.get("session"), "source": "manual",
                   "title": title, "steps": steps})
        return
    plan = load(key)
    if not plan or not plan.get("steps"):
        sys.exit("cfb-plans: no plan for this terminal yet")
    steps = plan["steps"]
    if cmd == "next":
        cur = next((i for i, s in enumerate(steps) if s["status"] == "in_progress"), None)
        if cur is not None:
            steps[cur]["status"] = "completed"
        nxt = next((i for i, s in enumerate(steps) if s["status"] == "pending"), None)
        if nxt is not None:
            steps[nxt]["status"] = "in_progress"
    elif cmd == "done":
        for s in steps:
            s["status"] = "completed"
    elif cmd in ("mark", "toggle") and len(argv) >= 2 and argv[1].isdigit():
        i = int(argv[1]) - 1
        if not 0 <= i < len(steps):
            sys.exit(f"cfb-plans: stage {argv[1]} does not exist (1..{len(steps)})")
        if cmd == "mark" and len(argv) >= 3 and argv[2] in STATUS:
            steps[i]["status"] = STATUS[argv[2]]
        elif cmd == "toggle":
            steps[i]["status"] = "pending" if steps[i]["status"] == "completed" else "completed"
            # Keep one stage current: the first one left to do.
            if not any(s["status"] == "in_progress" for s in steps):
                nxt = next((s for s in steps if s["status"] == "pending"), None)
                if nxt:
                    nxt["status"] = "in_progress"
        else:
            sys.exit(__doc__)
    else:
        sys.exit(__doc__)
    # Plan built from Claude tasks: the next TaskUpdate rebuilds steps from tasks, so update them too.
    for s in steps:
        if s.get("id") in plan.get("tasks", {}):
            plan["tasks"][s["id"]]["status"] = s["status"]
    save(key, plan)
    done = sum(s["status"] == "completed" for s in steps)
    print(f"cfb-plans: {done}/{len(steps)} done")


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode in ("codex", "claude", "agy"):
        data = {}
        try:
            data = json.loads(sys.stdin.read() or "{}")
            debug_log(mode, data)
            if mode == "claude":
                key = terminal()
                if key:
                    with locked():
                        from_claude(data, key)
            elif mode == "agy":
                key = terminal()
                if key:
                    with locked():
                        from_agy(data, key)
                print("{}")
            elif codex_needs_terminal(data):
                key = codex_terminal(data)  # hc lookup happens before the lock
                if key:
                    with locked():
                        from_codex(data, key)
                elif data.get("hook_event_name") == "SubagentStop":
                    print("{}")
        except Exception as e:  # a hook must never break the agent
            debug_log(mode + "-error", {"error": repr(e)})
            if mode == "agy" or mode == "codex" and data.get("hook_event_name") == "SubagentStop":
                print("{}")
        sys.exit(0)
    cli(sys.argv[1:])


if __name__ == "__main__":
    main()
