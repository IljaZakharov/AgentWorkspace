#!/usr/bin/env python3
"""Voice Hub script-only development FSM watchdog.

Cheap deterministic orchestrator: reads .agent/state.md + .agent/run.lock,
checks Codex budget and executor availability, renders stable prompts, launches
one external worker, or collects one finished worker. No LLM is used here.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PHASE_ORDER = {
    "planning": "implementation",
    "implementation": "verification",
    "review": "ready_for_acceptance",
}


def review_result_requires_fixes(text: str) -> str | None:
    """Return a blocker summary when an independent review is not ready.

    Codex/Claude process exit 0 only means the review command succeeded. A
    review can still require fixes; those must send the feature back to
    implementation instead of ready_for_acceptance.
    """
    low = text.lower()
    score_match = re.search(r"score\s*:\s*(\d+(?:\.\d+)?)\s*/\s*10", text, re.I)
    if score_match:
        try:
            if float(score_match.group(1)) < 8:
                return f"review score {score_match.group(1)}/10 below readiness threshold"
        except ValueError:
            pass
    blocker_match = re.search(
        r"blockers before ready_for_acceptance\s*:\s*(.+)", text, re.I
    )
    if blocker_match:
        blocker_text = blocker_match.group(1).strip()
        normalized_blocker = blocker_text.lower().rstrip(".").strip()
        none_blockers = {
            "none",
            "none found",
            "no",
            "no blockers",
            "no blockers found",
            "n/a",
            "na",
        }
        if normalized_blocker not in none_blockers:
            return f"review blockers before ready_for_acceptance: {blocker_text}"
    fixes_match = re.search(
        r"required fixes\s*:\s*(.*?)(?:\n\s*(?:optional notes|evidence inspected|notes)\s*:|\Z)",
        text,
        re.I | re.S,
    )
    if fixes_match:
        fixes = fixes_match.group(1).strip()
        normalized_fixes = fixes.lower().strip().rstrip(".")
        if fixes and normalized_fixes not in {"none", "no", "n/a", "na"}:
            first = next((line.strip(" -	") for line in fixes.splitlines() if line.strip()), fixes)
            return f"review required fixes: {first[:240]}"

    # Generic phrase scanning is a backstop for free-form reviews, but it must
    # not turn structured `Required fixes: None` / `Blockers: None` fields into
    # false blockers. The structured checks above already handled those fields.
    scrubbed_low = re.sub(
        r"required fixes\s*:\s*(?:none|no|n/a|na)\.?",
        "",
        low,
        flags=re.I,
    )
    scrubbed_low = re.sub(
        r"blockers before ready_for_acceptance\s*:\s*(?:none|no|n/a|na)\.?",
        "",
        scrubbed_low,
        flags=re.I,
    )
    for phrase in ("not ready", "must fix", "required fix"):
        if phrase in scrubbed_low:
            return f"review text contains {phrase!r}"
    return None
DISPATCH_PHASES = {"planning", "implementation", "review"}
TERMINAL_PHASES = {"accepted", "awaiting_acceptance_batch", "paused_checkpoint", "blocked"}
PARKABLE_PHASES = {"ready_for_acceptance"}
DEFAULT_THRESHOLD = 30

@dataclass
class State:
    bootstrap: str = "unknown"
    main_branch: str = "main"
    active_feature: str = "none"
    active_branch: str = "main"
    phase: str = "unknown"
    in_flight: str = "none"
    blocker: str = "none"
    next_safe_action: str = "unknown"


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def run(cmd: list[str] | str, *, cwd: Path, timeout: int = 60, check: bool = False) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=str(cwd), text=True, capture_output=True, timeout=timeout, check=check, shell=isinstance(cmd, str))


def read_state(path: Path) -> State:
    s = State()
    if not path.exists():
        return s
    for line in path.read_text().splitlines():
        if not line.startswith("- ") or ":" not in line:
            continue
        key, val = line[2:].split(":", 1)
        key = key.strip().lower()
        val = val.strip()
        if key == "bootstrap completed": s.bootstrap = val
        elif key == "main branch": s.main_branch = val
        elif key == "active feature": s.active_feature = val
        elif key == "active branch": s.active_branch = val
        elif key == "phase": s.phase = val.split()[0]
        elif key == "in-flight": s.in_flight = val
        elif key == "blocker": s.blocker = val
        elif key == "next safe action": s.next_safe_action = val
    return s


def patch_state(path: Path, updates: dict[str, str]) -> None:
    text = path.read_text() if path.exists() else "# Agent State\n"
    labels = {
        "phase": "Phase",
        "in_flight": "In-flight",
        "last_transition": "Last transition",
        "blocker": "Blocker",
        "next_safe_action": "Next safe action",
        "active_feature": "Active feature",
        "active_branch": "Active branch",
    }
    for key, val in updates.items():
        label = labels[key]
        pattern = re.compile(rf"^- {re.escape(label)}: .*$", re.M)
        replacement = f"- {label}: {val}"
        if pattern.search(text):
            text = pattern.sub(replacement, text)
        else:
            text += f"\n{replacement}\n"
    path.write_text(text)


def append_transition(root: Path, title: str, bullets: list[str], dry_run: bool) -> None:
    line = f"\n## {now_iso()} — {title}\n\n" + "".join(f"- {b}\n" for b in bullets)
    if dry_run:
        return
    p = root / ".agent" / "transition-log.md"
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open("a") as f:
        f.write(line)


def load_lock(root: Path) -> dict[str, Any] | None:
    p = root / ".agent" / "run.lock"
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text())
    except Exception as e:
        return {"parse_error": str(e), "path": str(p)}


def pid_alive(pid: Any) -> bool:
    try:
        pid = int(pid)
        if pid <= 0: return False
        os.kill(pid, 0)
        return True
    except Exception:
        return False


def codex_usage(root: Path, threshold: int) -> dict[str, Any]:
    script = root / "scripts" / "codex-usage.js"
    if not script.exists():
        return {"ok": True, "unknown": True, "reason": "scripts/codex-usage.js missing"}
    cp = run(["node", str(script), str(threshold)], cwd=root, timeout=45)
    raw = cp.stdout.strip()
    try:
        data = json.loads(raw) if raw else {}
    except Exception:
        data = {"ok": False, "parse_error": raw[:500]}
    data["exit_code"] = cp.returncode
    if cp.returncode != 0:
        data["ok"] = False
        data["stderr"] = cp.stderr.strip()[:500]
    return data


def remaining_percent(usage: dict[str, Any]) -> int | None:
    if not usage or usage.get("unknown"):
        return None
    if "primaryRemainingPercent" in usage:
        return usage.get("primaryRemainingPercent")
    primary = usage.get("primary") or {}
    return primary.get("remainingPercent")


def command_exists(name: str, root: Path) -> bool:
    return run(["bash", "-lc", f"command -v {shlex.quote(name)} >/dev/null"], cwd=root).returncode == 0


def recent_executor_failure(root: Path, executor: str) -> str | None:
    prompts = root / ".agent" / "prompts"
    if not prompts.exists():
        return None
    files: list[Path] = []
    files.extend(prompts.glob(f"*/*{executor}*.result.md"))
    files.extend(prompts.glob(f"*/*{executor}*.log"))
    files = sorted(set(files), key=lambda x: x.stat().st_mtime, reverse=True)[:8]
    haystack = "\n".join(f.read_text(errors="ignore")[-2000:] for f in files if f.exists())
    low = haystack.lower()
    if "monthly spend limit" in low or "usage limit" in low or "credit balance" in low:
        return "executor quota/spend limit"
    return None


def executor_unavailable_failure(root: Path, lock: dict[str, Any]) -> str | None:
    chunks: list[str] = []
    for key in ["result", "log"]:
        rel = lock.get(key)
        if not rel:
            continue
        fp = root / rel
        if fp.exists():
            chunks.append(fp.read_text(errors="ignore")[-4000:])
    low = "\n".join(chunks).lower()
    if "monthly spend limit" in low or "usage limit" in low or "credit balance" in low:
        return "executor quota/spend limit"
    if "command not found" in low or "no such file" in low:
        return "executor command/wrapper failed"
    return None


def latest_implementation_executor(root: Path) -> str | None:
    p = root / ".agent" / "token-usage.jsonl"
    if not p.exists():
        return None
    latest = None
    for line in p.read_text(errors="ignore").splitlines():
        try:
            r = json.loads(line)
        except Exception:
            continue
        if r.get("event") != "end":
            continue
        stage = str(r.get("stage", "")).lower()
        if any(x in stage for x in ["implementation", "repair", "slice", "coverage", "dictation", "tts", "layout"]):
            latest = r.get("executor")
    return latest


def feature_work_type(root: Path, feature: str) -> str:
    if not feature or feature == "none":
        return "unknown"
    p = root / feature
    if not p.exists():
        return "unknown"
    m = re.search(r"^- Work type:\s*(.+)$", p.read_text(errors="ignore"), re.M)
    return m.group(1).strip().lower() if m else "unknown"


def claude_marked_unavailable(root: Path) -> bool:
    """Return true when project state explicitly disables Claude fallback.

    The blocked-state manager may mark Claude unavailable after provider errors
    (monthly spend limit, persistent API 5xx, auth failure). The FSM should
    honor that policy deterministically instead of repeatedly dispatching Claude.
    """
    state_path = root / ".agent" / "state.md"
    if not state_path.exists():
        return False
    text = state_path.read_text(errors="ignore").lower()
    markers = [
        "claude is expired/unavailable",
        "claude unavailable",
        "use codex only",
    ]
    return any(marker in text for marker in markers)


def preferred_executors(root: Path, state: State) -> list[str]:
    phase = state.phase
    work_type = feature_work_type(root, state.active_feature)
    if claude_marked_unavailable(root):
        return ["codex", "claude-code"]
    if phase == "planning":
        return ["claude-code", "codex"] if "front" in work_type or "ui" in work_type else ["codex", "claude-code"]
    if phase == "review":
        impl = latest_implementation_executor(root)
        if impl == "codex":
            return ["claude-code", "codex"]
        if impl == "claude-code":
            return ["codex", "claude-code"]
        return ["claude-code", "codex"]
    return ["codex", "claude-code"]


def executor_available(root: Path, executor: str, usage: dict[str, Any], threshold: int) -> tuple[bool, str]:
    if executor == "codex":
        if not command_exists("codex", root):
            return False, "codex command missing"
        rem = remaining_percent(usage)
        if usage.get("ok") is False:
            return False, f"codex budget unavailable/below threshold: remaining={rem}, reason={usage.get('stderr') or usage.get('reason') or usage.get('parse_error')}"
        if rem is not None and rem < threshold:
            return False, f"codex remaining {rem}% < {threshold}%"
        if not (root / "scripts" / "agent-codex.sh").exists():
            return False, "scripts/agent-codex.sh missing"
        return True, "ok"
    if executor == "claude-code":
        if claude_marked_unavailable(root):
            return False, "claude marked unavailable by project policy/state"
        if not command_exists("claude", root):
            return False, "claude command missing"
        if not (root / "scripts" / "agent-claude-code.sh").exists():
            return False, "scripts/agent-claude-code.sh missing"
        recent = recent_executor_failure(root, executor)
        if recent:
            return False, f"claude-code unavailable: {recent}"
        return True, "ok"
    return False, f"unknown executor {executor}"


def choose_executor(root: Path, state: State, usage: dict[str, Any], threshold: int) -> tuple[str | None, list[str]]:
    notes = []
    for ex in preferred_executors(root, state):
        ok, reason = executor_available(root, ex, usage, threshold)
        notes.append(f"{ex}: {reason}")
        if ok:
            return ex, notes
    return None, notes


def template_path(root: Path, phase: str) -> Path:
    name = {"planning": "planner.md", "implementation": "implementer.md", "review": "reviewer.md"}.get(phase, f"{phase}.md")
    return root / "scripts" / "watchdog" / "templates" / name


def render_template(root: Path, state: State, executor: str) -> str:
    path = template_path(root, state.phase)
    if not path.exists():
        raise RuntimeError(f"template missing: {path}")
    spec_text = ""
    spec_path = root / state.active_feature
    if spec_path.exists():
        spec_text = spec_path.read_text(errors="ignore")
    vars = {
        "repo": str(root),
        "phase": state.phase,
        "branch": state.active_branch,
        "feature_spec": state.active_feature,
        "feature_id": Path(state.active_feature).stem if state.active_feature != "none" else "none",
        "executor": executor,
        "quality_gate": "npm run gate:release",
        "timestamp": now_iso(),
        "feature_spec_body": spec_text,
    }
    text = path.read_text()
    for k, v in vars.items():
        text = text.replace("{{" + k + "}}", v)
    return text


def safe_slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "-", s).strip("-")[:80] or "stage"


def ensure_branch(root: Path, branch: str, dry_run: bool) -> None:
    if not branch or branch in {"main", "none"}:
        return
    current = run(["git", "branch", "--show-current"], cwd=root).stdout.strip()
    if current == branch:
        return
    status = run(["git", "status", "--porcelain"], cwd=root).stdout.strip()
    if status:
        raise RuntimeError(f"cannot switch to {branch}: working tree has uncommitted changes")
    exists = run(["git", "show-ref", "--verify", "--quiet", f"refs/heads/{branch}"], cwd=root).returncode == 0
    if dry_run:
        return
    if exists:
        cp = run(["git", "checkout", branch], cwd=root, timeout=60)
    else:
        cp = run(["git", "checkout", "-b", branch], cwd=root, timeout=60)
    if cp.returncode != 0:
        raise RuntimeError(f"failed to checkout {branch}: {cp.stderr or cp.stdout}")


def advance_spec_to_planning(root: Path, state: State, dry_run: bool) -> dict[str, Any]:
    """Promote a ready feature spec into planning before dispatching a planner.

    Feature rows can legitimately enter the queue as `spec` once Ilia has
    provided enough acceptance criteria. The FSM previously treated that as an
    unknown phase and stalled. This deterministic transition records the phase
    gate and leaves the next burst step to dispatch the normal planning worker.
    """
    spec_path = root / state.active_feature
    if state.active_feature in {"none", ""} or not spec_path.exists():
        return {"action": "spec_to_planning", "next_phase": "blocked", "reason": f"active feature spec missing: {state.active_feature}"}
    if dry_run:
        return {"action": "spec_to_planning", "dry_run": True, "next_phase": "planning", "feature": state.active_feature}

    text = spec_path.read_text(errors="ignore")
    text = re.sub(r"^- Status: .*$", "- Status: planning", text, count=1, flags=re.M)
    text = re.sub(r"^- Branch: .*$", f"- Branch: {state.active_branch}", text, count=1, flags=re.M)
    spec_path.write_text(text)
    _replace_feature_row(root, state.active_feature, status="planning", branch=state.active_branch)
    patch_state(root / ".agent" / "state.md", {
        "phase": "planning",
        "in_flight": "none",
        "last_transition": f"{now_iso()} — feature spec accepted for planning",
        "blocker": "none",
        "next_safe_action": "dispatch planning worker",
    })
    append_transition(root, "spec to planning", [
        f"Feature: `{state.active_feature}`",
        f"Branch: `{state.active_branch}`",
        "Reason: feature spec has enough acceptance criteria for a planner worker; continue via normal planning dispatch.",
    ], dry_run=False)
    return {"action": "spec_to_planning", "next_phase": "planning", "feature": state.active_feature}


def dispatch(root: Path, state: State, executor: str, dry_run: bool) -> dict[str, Any]:
    ensure_branch(root, state.active_branch, dry_run)
    date_dir = root / ".agent" / "prompts" / datetime.now(timezone.utc).strftime("%Y-%m-%d")
    date_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%H%M")
    stage = f"{state.phase}-{executor}-{safe_slug(Path(state.active_feature).stem)}"
    base = date_dir / f"{stamp}-{safe_slug(stage)}"
    prompt_file = base.with_suffix(".prompt.md")
    result_file = base.with_suffix(".result.md")
    log_file = base.with_suffix(".log")
    exit_file = base.with_suffix(".exitcode")
    launch_file = base.with_suffix(".launch.sh")
    prompt = render_template(root, state, executor)
    if dry_run:
        return {"action": "dispatch", "dry_run": True, "executor": executor, "stage": stage, "prompt_preview": prompt[:1000]}
    prompt_file.write_text(prompt)
    if executor == "codex":
        wrapper = "scripts/agent-codex.sh"
        cmd = f"cd {shlex.quote(str(root))} && AGENT_STAGE={shlex.quote(stage)} CODEX_OUTPUT_LAST_MESSAGE={shlex.quote(str(result_file))} {wrapper} < {shlex.quote(str(prompt_file))} > {shlex.quote(str(log_file))} 2>&1; code=$?; echo $code > {shlex.quote(str(exit_file))}; exit $code"
    else:
        wrapper = "scripts/agent-claude-code.sh"
        cmd = f"cd {shlex.quote(str(root))} && AGENT_STAGE={shlex.quote(stage)} AGENT_PROMPT_FILE={shlex.quote(str(prompt_file))} AGENT_RESULT_FILE={shlex.quote(str(result_file))} {wrapper} > {shlex.quote(str(log_file))} 2>&1; code=$?; echo $code > {shlex.quote(str(exit_file))}; exit $code"
    launch_file.write_text("#!/usr/bin/env bash\nset -uo pipefail\n" + cmd + "\n")
    launch_file.chmod(0o755)
    proc = subprocess.Popen(["bash", str(launch_file)], cwd=str(root), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    lock = {
        "feature": state.active_feature,
        "branch": state.active_branch,
        "phase": state.phase,
        "executor": executor,
        "pid": proc.pid,
        "started_at": now_iso(),
        "prompt": str(prompt_file.relative_to(root)),
        "result": str(result_file.relative_to(root)),
        "log": str(log_file.relative_to(root)),
        "exitcode": str(exit_file.relative_to(root)),
        "next_action": "COLLECT only: verify pid/result/diff/gates; do not dispatch another job in same tick",
    }
    (root / ".agent" / "run.lock").write_text(json.dumps(lock, indent=2) + "\n")
    patch_state(root / ".agent" / "state.md", {
        "in_flight": f"{state.phase} via {executor} since {lock['started_at']} (see .agent/run.lock)",
        "last_transition": f"{lock['started_at']} — dispatched {state.phase} via {executor}",
        "next_safe_action": "COLLECT .agent/run.lock only; do not dispatch another job in same tick",
    })
    append_transition(root, f"dispatch {state.phase} via {executor}", [
        f"Feature: `{state.active_feature}`",
        f"Branch: `{state.active_branch}`",
        f"Prompt: `{lock['prompt']}`",
        f"Result: `{lock['result']}`",
        f"PID: `{proc.pid}`",
    ], dry_run=False)
    return {"action": "dispatch", "executor": executor, "pid": proc.pid, "prompt": lock["prompt"], "result": lock["result"]}


def collect(root: Path, state: State, lock: dict[str, Any], dry_run: bool) -> dict[str, Any]:
    result = root / lock.get("result", "")
    exitcode = root / lock.get("exitcode", "")
    code_txt = exitcode.read_text().strip() if exitcode.exists() else "missing"
    ok = code_txt == "0"
    phase = lock.get("phase", state.phase)
    next_phase = PHASE_ORDER.get(phase, "blocked") if ok else "blocked"
    summary = ""
    review_blocker = None
    if result.exists():
        text = result.read_text(errors="ignore")
        summary = text[-2000:]
        if ok and phase == "review":
            review_blocker = review_result_requires_fixes(text)
            if review_blocker:
                next_phase = "implementation"
    if dry_run:
        res = {"action": "collect", "dry_run": True, "exitcode": code_txt, "next_phase": next_phase, "result_tail": summary}
        if review_blocker:
            res["review_blocker"] = review_blocker
        return res
    (root / ".agent" / "run.lock").unlink(missing_ok=True)
    if ok:
        blocker_text = "none"
        next_safe_action = "run verification" if next_phase == "verification" else ("dispatch review" if next_phase == "review" else "wait for Ilia acceptance")
        if review_blocker:
            blocker_text = review_blocker
            next_safe_action = "dispatch narrow implementation repair for review required fixes"
        elif next_phase == "ready_for_acceptance":
            blocker_text = "none — awaiting Ilia manual acceptance"
        patch_state(root / ".agent" / "state.md", {
            "phase": next_phase,
            "in_flight": "none",
            "last_transition": f"{now_iso()} — collected {lock.get('phase')} result from {lock.get('executor')} exit=0; next phase {next_phase}",
            "blocker": blocker_text,
            "next_safe_action": next_safe_action,
        })
    else:
        unavailable = executor_unavailable_failure(root, lock)
        if unavailable and lock.get("phase") in DISPATCH_PHASES:
            retry_phase = str(lock.get("phase"))
            patch_state(root / ".agent" / "state.md", {
                "phase": retry_phase,
                "in_flight": "none",
                "last_transition": f"{now_iso()} — collected {retry_phase} result from {lock.get('executor')} exit={code_txt}; executor unavailable, retry fallback",
                "blocker": f"{lock.get('executor')} unavailable ({unavailable}); retry same phase with fallback executor",
                "next_safe_action": "dispatch fallback executor on next FSM tick",
            })
            next_phase = retry_phase
        else:
            patch_state(root / ".agent" / "state.md", {
                "phase": "blocked",
                "in_flight": "none",
                "last_transition": f"{now_iso()} — collected {lock.get('phase')} result from {lock.get('executor')} exit={code_txt}; blocked",
                "blocker": f"{lock.get('executor')} {lock.get('phase')} failed with exit {code_txt}; inspect `{lock.get('result')}` / `{lock.get('log')}`",
                "next_safe_action": "manual manager/audit diagnosis or explicit retry",
            })
    append_transition(root, f"collect {lock.get('phase')} from {lock.get('executor')}", [
        f"Exit: `{code_txt}`",
        f"Result: `{lock.get('result')}`",
        f"Next phase: `{next_phase if ok else 'blocked'}`",
        *( [f"Review blocker: `{review_blocker}`"] if review_blocker else [] ),
    ], dry_run=False)
    res = {"action": "collect", "exitcode": code_txt, "next_phase": next_phase if ok else "blocked", "result_tail": summary}
    if review_blocker:
        res["review_blocker"] = review_blocker
    return res



def _git(root: Path, args: list[str], timeout: int = 120) -> subprocess.CompletedProcess:
    return run(["git", *args], cwd=root, timeout=timeout)


def _parse_feature_rows(root: Path) -> list[dict[str, Any]]:
    path = root / ".agent" / "features.md"
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    for idx, line in enumerate(path.read_text().splitlines()):
        stripped = line.strip()
        if not stripped.startswith("|") or "---" in stripped:
            continue
        cells = [c.strip() for c in stripped.strip("|").split("|")]
        if len(cells) < 6 or not cells[0].isdigit():
            continue
        rows.append({
            "line_index": idx,
            "priority": cells[0],
            "feature": cells[1],
            "spec": cells[2],
            "status": cells[3],
            "branch": cells[4],
            "notes": cells[5],
            "cells": cells,
        })
    return rows


def _replace_feature_row(root: Path, spec: str, *, status: str | None = None, branch: str | None = None, notes: str | None = None) -> bool:
    path = root / ".agent" / "features.md"
    lines = path.read_text().splitlines()
    rows = _parse_feature_rows(root)
    for row in rows:
        if row["spec"] != spec:
            continue
        cells = row["cells"]
        if status is not None:
            cells[3] = status
        if branch is not None:
            cells[4] = branch
        if notes is not None:
            cells[5] = notes
        lines[row["line_index"]] = "| " + " | ".join(cells) + " |"
        path.write_text("\n".join(lines) + "\n")
        return True
    return False


def _eligible_next_feature(root: Path, current_spec: str) -> dict[str, Any] | None:
    for row in _parse_feature_rows(root):
        spec = row["spec"]
        status = row["status"].lower()
        notes = row["notes"].lower()
        if spec == current_spec:
            continue
        if "accepted" in status or "deferred" in status:
            continue
        if "parked" in status or "parked" in notes:
            continue
        if status.startswith("blocked") or "waiting on ilia" in notes:
            continue
        if any(status.startswith(p) for p in ["spec", "planning", "implementation", "verification", "review"]):
            return row
    return None


def _fresh_branch_name(branch: str) -> str:
    if not branch or branch == "main":
        return branch
    date = datetime.now(timezone.utc).strftime("%Y%m%d")
    base = re.sub(r"-fsm-\d{8}.*$", "", branch)
    return f"{base}-fsm-{date}"


def _normalize_generated_prompt_artifacts(root: Path) -> None:
    prompts = root / ".agent" / "prompts"
    if not prompts.exists():
        return
    for path in prompts.glob("**/*.md"):
        try:
            original = path.read_text()
        except UnicodeDecodeError:
            continue
        normalized = "\n".join(line.rstrip() for line in original.splitlines())
        if original.endswith("\n"):
            normalized += "\n"
        if normalized != original:
            path.write_text(normalized)


def _commit_if_dirty(root: Path, message: str, dry_run: bool) -> str | None:
    dirty = _git(root, ["status", "--porcelain"]).stdout.strip()
    if not dirty:
        return _git(root, ["rev-parse", "--short", "HEAD"]).stdout.strip()
    if dry_run:
        return "DRY_RUN_DIRTY"
    _normalize_generated_prompt_artifacts(root)
    cp = _git(root, ["add", "-A"], timeout=120)
    if cp.returncode != 0:
        raise RuntimeError(cp.stderr or cp.stdout)
    cp = _git(root, ["diff", "--cached", "--check"], timeout=120)
    if cp.returncode != 0:
        raise RuntimeError(cp.stderr or cp.stdout)
    staged = _git(root, ["diff", "--cached", "--quiet"]).returncode != 0
    if staged:
        cp = _git(root, ["commit", "-m", message], timeout=120)
        if cp.returncode != 0:
            raise RuntimeError(cp.stderr or cp.stdout)
    return _git(root, ["rev-parse", "--short", "HEAD"]).stdout.strip()


def park_and_advance(root: Path, state: State, dry_run: bool) -> dict[str, Any]:
    """Park ready_for_acceptance feature and select next eligible backlog item.

    This is intentionally one lifecycle action: it may commit a clean checkpoint
    and update state, but it does not also dispatch a worker. The next tick
    dispatches from the new phase.
    """
    current = state.active_feature
    current_branch = _git(root, ["branch", "--show-current"]).stdout.strip()
    parked_commit = _commit_if_dirty(root, f"chore(agent): park {Path(current).stem} for acceptance", dry_run)

    main_branch = state.main_branch or "main"
    if current_branch != main_branch:
        if dry_run:
            # _commit_if_dirty is non-mutating in dry-run, so the tree may remain
            # dirty here. Real park commits first, then requires a clean checkout.
            pass
        else:
            if _git(root, ["status", "--porcelain"]).stdout.strip():
                raise RuntimeError("cannot checkout main after checkpoint: working tree still dirty")
            cp = _git(root, ["checkout", main_branch], timeout=120)
            if cp.returncode != 0:
                raise RuntimeError(cp.stderr or cp.stdout)

    parked_note = f"ready for Ilia manual acceptance; parked at {current_branch}@{parked_commit}; automation continues to next eligible feature."
    if not dry_run:
        _replace_feature_row(root, current, status="ready_for_acceptance / PARKED", branch=current_branch, notes=parked_note)

    next_row = _eligible_next_feature(root, current)
    if not next_row:
        if not dry_run:
            patch_state(root / ".agent" / "state.md", {
                "phase": "awaiting_acceptance_batch",
                "in_flight": "none",
                "last_transition": f"{now_iso()} — parked {current}; no eligible next feature",
                "blocker": "all remaining features are accepted/parked/blocked/deferred",
                "next_safe_action": "wait for Ilia acceptance or new backlog",
            })
            append_transition(root, "park current feature; no eligible next feature", [
                f"Parked: `{current}` at `{current_branch}@{parked_commit}`",
                "No eligible backlog row found.",
            ], dry_run=False)
        return {"action": "park", "parked": current, "parked_commit": parked_commit, "next": None}

    next_branch = next_row["branch"]
    # If the configured branch already exists, use a fresh branch from main for repair work
    # to avoid reviving stale dirty lifecycle state from old branches.
    if next_branch and next_branch != main_branch and _git(root, ["show-ref", "--verify", "--quiet", f"refs/heads/{next_branch}"]).returncode == 0:
        fresh = _fresh_branch_name(next_branch)
        if fresh != next_branch:
            next_branch = fresh
            if not dry_run:
                _replace_feature_row(root, next_row["spec"], branch=next_branch, notes=(next_row["notes"] + f" Fresh FSM branch from main: {next_branch}."))

    if not dry_run:
        patch_state(root / ".agent" / "state.md", {
            "active_feature": next_row["spec"],
            "active_branch": next_branch,
            "phase": next_row["status"].split()[0],
            "in_flight": "none",
            "last_transition": f"{now_iso()} — parked {Path(current).stem}; selected next feature {Path(next_row['spec']).stem}",
            "blocker": "none",
            "next_safe_action": "dispatch next feature worker on next FSM tick",
        })
        append_transition(root, "park ready feature and advance backlog", [
            f"Parked: `{current}` at `{current_branch}@{parked_commit}`",
            f"Next feature: `{next_row['spec']}`",
            f"Next branch: `{next_branch}`",
            "No dispatch in this same tick; next FSM tick handles the new phase.",
        ], dry_run=False)
        _commit_if_dirty(root, f"chore(agent): park {Path(current).stem} and advance backlog", dry_run=False)
        if next_branch and next_branch != main_branch:
            exists = _git(root, ["show-ref", "--verify", "--quiet", f"refs/heads/{next_branch}"]).returncode == 0
            cp = _git(root, ["checkout", next_branch] if exists else ["checkout", "-b", next_branch], timeout=120)
            if cp.returncode != 0:
                raise RuntimeError(cp.stderr or cp.stdout)
            # Bring lifecycle handoff commit into the worker branch when it was pre-existing.
            if exists:
                cp = _git(root, ["merge", "--no-edit", main_branch], timeout=180)
                if cp.returncode != 0:
                    _git(root, ["merge", "--abort"], timeout=60)
                    raise RuntimeError(f"failed to merge {main_branch} into {next_branch}: {cp.stderr or cp.stdout}")
    return {"action": "park", "parked": current, "parked_commit": parked_commit, "next_feature": next_row["spec"], "next_branch": next_branch, "next_phase": next_row["status"].split()[0]}

def verify(root: Path, state: State, dry_run: bool) -> dict[str, Any]:
    if dry_run:
        return {"action": "verification", "dry_run": True, "command": "npm run gate:release"}
    start = time.time()
    cp = run(["bash", "-lc", "npm run gate:release"], cwd=root, timeout=1800)
    out_dir = root / ".agent" / "verification"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out_file = out_dir / f"{stamp}-gate-release.log"
    out_file.write_text(cp.stdout + "\n--- STDERR ---\n" + cp.stderr)
    if cp.returncode == 0:
        patch_state(root / ".agent" / "state.md", {
            "phase": "review",
            "in_flight": "none",
            "last_transition": f"{now_iso()} — release gate passed in {int(time.time()-start)}s; next phase review",
            "blocker": "none",
            "next_safe_action": "dispatch review worker",
        })
        next_phase = "review"
    else:
        patch_state(root / ".agent" / "state.md", {
            "phase": "implementation",
            "in_flight": "none",
            "last_transition": f"{now_iso()} — release gate failed in {int(time.time()-start)}s; return to implementation",
            "blocker": f"verification failed; inspect `{out_file.relative_to(root)}`",
            "next_safe_action": "dispatch repair implementation worker after reviewing failure summary",
        })
        next_phase = "implementation"
    append_transition(root, "verification gate", [f"Command: `npm run gate:release`", f"Exit: `{cp.returncode}`", f"Log: `{out_file.relative_to(root)}`", f"Next phase: `{next_phase}`"], dry_run=False)
    return {"action": "verification", "exitcode": cp.returncode, "next_phase": next_phase, "log": str(out_file.relative_to(root))}


def decide(root: Path, threshold: int) -> tuple[str, dict[str, Any]]:
    state = read_state(root / ".agent" / "state.md")
    lock = load_lock(root)
    usage = codex_usage(root, threshold)
    if lock:
        if lock.get("parse_error"):
            return "blocked", {"reason": "run.lock parse error", "lock": lock}
        if pid_alive(lock.get("pid")):
            return "idle", {"reason": "worker pid alive", "pid": lock.get("pid"), "phase": lock.get("phase")}
        return "collect", {"state": state, "lock": lock, "usage": usage}
    if state.phase in PARKABLE_PHASES:
        return "park", {"state": state, "usage": usage}
    if state.phase in TERMINAL_PHASES:
        return "idle", {"reason": f"terminal/paused phase {state.phase}", "state": state, "usage": usage}
    if state.phase == "verification":
        return "verification", {"state": state, "usage": usage}
    if state.phase == "spec":
        return "spec_to_planning", {"state": state, "usage": usage}
    if state.phase in DISPATCH_PHASES:
        executor, notes = choose_executor(root, state, usage, threshold)
        if not executor:
            return "blocked", {"reason": "no executor available", "executor_notes": notes, "usage": usage, "state": state}
        return "dispatch", {"state": state, "executor": executor, "executor_notes": notes, "usage": usage}
    return "blocked", {"reason": f"unknown/non-dispatchable phase {state.phase}", "state": state, "usage": usage}


def execute_action(root: Path, action: str, info: dict[str, Any], dry_run: bool) -> dict[str, Any]:
    if action == "idle":
        return {"action": "idle", **serializable(info)}
    if action == "blocked":
        return {"action": "blocked", **serializable(info)}
    if action == "collect":
        return collect(root, info["state"], info["lock"], dry_run)
    if action == "verification":
        return verify(root, info["state"], dry_run)
    if action == "spec_to_planning":
        return advance_spec_to_planning(root, info["state"], dry_run)
    if action == "dispatch":
        res = dispatch(root, info["state"], info["executor"], dry_run)
        res["executor_notes"] = info.get("executor_notes")
        return res
    if action == "park":
        return park_and_advance(root, info["state"], dry_run)
    return {"action": action, "info": serializable(info)}


def should_checkpoint_after(action: str, res: dict[str, Any]) -> bool:
    """Checkpoint safe deterministic burst steps before the next worker dispatch.

    Do not commit implementation code immediately after collect when the next
    required step is verification; let the release gate prove it first. Do
    commit planning artifacts, completed review artifacts, successful gate logs,
    and park handoff state so the following worker sees a clean lifecycle point.
    """
    if action == "collect":
        return res.get("next_phase") in {"implementation", "ready_for_acceptance"}
    if action == "verification":
        return res.get("exitcode") == 0 and res.get("next_phase") == "review"
    if action == "park":
        return True
    if action == "spec_to_planning":
        return res.get("next_phase") == "planning"
    return False


def run_single_step(root: Path, threshold: int, dry_run: bool) -> tuple[int, dict[str, Any]]:
    action, info = decide(root, threshold)
    if action == "idle":
        return 0, execute_action(root, action, info, dry_run)
    if action == "blocked":
        return 2, execute_action(root, action, info, dry_run)
    return 0, execute_action(root, action, info, dry_run)


def run_burst(root: Path, threshold: int, max_steps: int) -> tuple[int, dict[str, Any]]:
    """Run deterministic non-worker transitions until first worker dispatch/blocker.

    Bounded by max_steps and never dispatches more than one Claude/Codex worker.
    This closes the 20-minute gaps between collect -> gate -> review dispatch,
    and ready_for_acceptance -> park -> next feature gate -> dispatch.
    """
    steps: list[dict[str, Any]] = []
    for index in range(max_steps):
        action, info = decide(root, threshold)
        if action == "idle":
            res = execute_action(root, action, info, False)
            steps.append(res)
            return 0, {"action": "burst", "status": "idle", "steps": steps}
        if action == "blocked":
            res = execute_action(root, action, info, False)
            steps.append(res)
            return 2, {"action": "burst", "status": "blocked", "steps": steps}
        res = execute_action(root, action, info, False)
        steps.append(res)
        if should_checkpoint_after(action, res):
            commit = _commit_if_dirty(root, f"chore(agent): fsm burst checkpoint after {action}", dry_run=False)
            steps.append({"action": "checkpoint", "after": action, "commit": commit})
        if action == "dispatch":
            return 0, {"action": "burst", "status": "dispatched", "steps": steps}
        if res.get("next_phase") == "blocked":
            return 2, {"action": "burst", "status": "blocked", "steps": steps}
    return 2, {"action": "burst", "status": "max_steps_exceeded", "max_steps": max_steps, "steps": steps}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=os.getcwd())
    ap.add_argument("--threshold", type=int, default=int(os.getenv("CODEX_MIN_PRIMARY_REMAINING_PERCENT", DEFAULT_THRESHOLD)))
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--burst", action="store_true", help="chain safe deterministic transitions until first worker dispatch/blocker")
    ap.add_argument("--max-burst-steps", type=int, default=6)
    args = ap.parse_args()
    root = Path(args.repo).resolve()
    if args.burst and not args.dry_run:
        code, res = run_burst(root, args.threshold, args.max_burst_steps)
    else:
        code, res = run_single_step(root, args.threshold, args.dry_run)
    if args.dry_run or args.json or code != 0 or res.get("action") != "idle":
        print(json.dumps(serializable(res), indent=2, ensure_ascii=False))
    return code


def serializable(obj: Any) -> Any:
    if isinstance(obj, State):
        return obj.__dict__
    if isinstance(obj, Path):
        return str(obj)
    if isinstance(obj, dict):
        return {k: serializable(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [serializable(x) for x in obj]
    return obj

if __name__ == "__main__":
    raise SystemExit(main())
