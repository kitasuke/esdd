#!/usr/bin/env python3
# Keeps method rules out of prose when a program can check them.
#
# Method documents: docs/*.md, skills/*/SKILL.md. Checker code: src/*.ts.
#
# PostToolUse (Write|Edit|MultiEdit): when an edit adds rule text (80 characters or more) to a method
#   document, remind once per file per session to turn each mechanically checkable rule into a check.
#   Never blocks.
# PreToolUse (Bash, git commit): block a commit that adds 3 or more lines to method documents with no
#   checker code staged, unless the message has a `Check: <check>` or `No-check: <why>` line.
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile

DOCS = re.compile(r"^(docs/[^/]+\.md|skills/[^/]+/SKILL\.md)$")
CODE = re.compile(r"^src/[^/]+\.ts$")
HOOK = ".claude/hooks/rule-check-gate.py"
# at the start of a line (a heredoc or -F file) or right after the quote of a `-m '...'`
TRAILER = re.compile(r"(?:^|[\s'\"])(?:Check|No-check):\s*\S", re.M)

REMINDER = (
    "{rel} is a method document, and this edit adds rule text. Prose rules are applied by a reader, so first "
    "decide for each new rule whether a program can check it from files the method already has (IR YAML, the "
    "PRD frame, a design doc's Markdown, an answer ledger, routing files, test sources). If it can, add the "
    "check with a test in src/ in the same change and name the check in the text, so the rule is enforced "
    "instead of described. If it needs judgment, the codebase or an external system, keep it short and put a "
    "`No-check: <why>` line in the commit message; the commit is blocked without a `Check:` or `No-check:` line "
    "when no checker code changes. Trial anecdotes (\"In one trial...\") belong in the trials record, not in the rule."
)


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=10).stdout


def repo_root(d):
    """The root of the checkout this hook belongs to, or None for any other repository"""
    try:
        root = git(d, "rev-parse", "--show-toplevel").strip()
    except Exception:
        return None
    return root if root and os.path.exists(os.path.join(root, HOOK)) else None


def post_tool_use(payload):
    inp = payload.get("tool_input") or {}
    path = inp.get("file_path") or ""
    if not path or not os.path.isdir(os.path.dirname(path)):
        return
    root = repo_root(os.path.dirname(path))
    if not root:
        return
    rel = os.path.relpath(path, root)
    if not DOCS.match(rel):
        return
    name = payload.get("tool_name")
    if name == "Write":
        added = len(inp.get("content") or "")
    elif name == "MultiEdit":
        added = sum(len(e.get("new_string") or "") - len(e.get("old_string") or "") for e in inp.get("edits") or [])
    else:
        added = len(inp.get("new_string") or "") - len(inp.get("old_string") or "")
    if added < 80:
        return
    marker = os.path.join(tempfile.gettempdir(), f"rule-check-{payload.get('session_id', 'x')}-{rel.replace('/', '_')}")
    if os.path.exists(marker):
        return
    open(marker, "w").close()
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": REMINDER.format(rel=rel)}}))


def commit_dir(command, cwd):
    """The directory a `git commit` in the command runs in: `cd X &&`, `git -C X`, or the session's cwd"""
    d = cwd
    m = re.search(r"(?:^|&&|;)\s*cd\s+(\"[^\"]+\"|'[^']+'|\S+)\s*&&[^;]*?\bgit\b[^;&|]*\bcommit\b", command)
    if m:
        d = os.path.expanduser(m.group(1).strip("\"'"))
    m = re.search(r"\bgit\s+-C\s+(\"[^\"]+\"|'[^']+'|\S+)[^;&|]*\bcommit\b", command)
    if m:
        d = os.path.expanduser(m.group(1).strip("\"'"))
    return d if os.path.isabs(d) else os.path.join(cwd, d)


def message_text(command, d):
    """The commit message as far as it can be read: the command text (-m, heredocs) plus any -F file"""
    text = command
    for m in re.finditer(r"(?:-F|--file)(?:\s+|=)(\"[^\"]+\"|'[^']+'|\S+)", command):
        f = m.group(1).strip("\"'")
        if f == "-":
            continue
        try:
            text += "\n" + open(os.path.expanduser(f if os.path.isabs(f) else os.path.join(d, f))).read()
        except OSError:
            pass
    return text


def pre_tool_use(payload):
    command = (payload.get("tool_input") or {}).get("command") or ""
    if not re.search(r"\bgit\b[^;&|]*\bcommit\b", command):
        return
    if "--amend" in command and "--no-edit" in command:
        return
    d = commit_dir(command, payload.get("cwd") or os.getcwd())
    if not os.path.isdir(d):
        return
    root = repo_root(d)
    if not root:
        return
    names = git(root, "diff", "--cached", "--name-only").split()
    # `git commit -a`, or `git add ... && git commit` in one command: the files are not staged yet
    if re.search(r"\bcommit\b[^;&|]*\s(-a|--all)\b", command):
        names += git(root, "diff", "--name-only").split()
    for m in re.finditer(r"\bgit\s+add\s+([^;&|]+)", command):
        try:
            names += [p for p in shlex.split(m.group(1)) if not p.startswith("-")]
        except ValueError:
            pass
    names = sorted(set(names))
    docs = [n for n in names if DOCS.match(n)]
    if not docs or any(CODE.match(n) for n in names):
        return
    added = 0
    for f in docs:
        diff = git(root, "diff", "--cached", "--unified=0", "--", f) or git(root, "diff", "--unified=0", "--", f)
        added += sum(1 for line in diff.splitlines() if line.startswith("+") and not line.startswith("+++") and line[1:].strip())
    if added < 3 or TRAILER.search(message_text(command, d)):
        return
    reason = (
        f"This commit adds {added} lines to method documents ({', '.join(docs)}) and changes no checker code. "
        "Decide for each new rule whether a program can check it from the method's files; if so, add the check "
        "and its test to this commit. Otherwise add a line to the commit message: `Check: <check name>` when an "
        "existing check already enforces it, or `No-check: <why it needs judgment>`. Trial records and wording "
        "fixes take `No-check: record` / `No-check: wording`."
    )
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}))


def main():
    try:
        payload = json.load(sys.stdin)
    except ValueError:
        return
    event = payload.get("hook_event_name")
    if event == "PreToolUse" and payload.get("tool_name") == "Bash":
        pre_tool_use(payload)
    elif event == "PostToolUse" and payload.get("tool_name") in ("Write", "Edit", "MultiEdit"):
        post_tool_use(payload)


main()
