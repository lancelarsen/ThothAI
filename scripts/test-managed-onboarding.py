"""Exercise managed setup from installed skills in two disposable Windows projects.

Python 3.11+, Windows x64. Pass --ref and --installer to test a public GitHub
revision, or --skills to test the candidate skill tree before publication.
Use --cache to reuse an existing verified bootstrap cache. Only the disposable
Codex home below receives project trust. Interview and host evidence in this
harness are explicit fixture inputs. No live account or model call is needed.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def check(command, cwd, env, *, output=None, expect_success=True, expected_exit=None):
    # Full setup on Windows can exceed 15 minutes while writing and verifying all roles.
    timeout = 1800 if output and output.name == 'apply.json' else 900
    result = subprocess.run([str(value) for value in command], cwd=cwd, env=env,
                            capture_output=True, text=True, encoding="utf-8", timeout=timeout)
    if output:
        output.write_text(result.stdout, encoding="utf-8")
        output.with_suffix(".stderr").write_text(result.stderr, encoding="utf-8")
    unexpected = result.returncode != expected_exit if expected_exit is not None else expect_success != (result.returncode == 0)
    if unexpected:
        raise RuntimeError(f"{command[0]} exited {result.returncode}: {(result.stderr or result.stdout)[-1800:]}")
    return result.stdout


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def exercise(project, env, assets, cache, existing):
    project.mkdir()
    existing_readme = "Garden Journal helps a home gardener track plantings. These notes predate Thoth.\n"
    if existing:
        (project / "README.md").write_text(existing_readme, encoding="utf-8")
    reports = project.parent / (project.name + "-reports")
    reports.mkdir()
    config_path = reports / "bootstrap.json"
    config = json.loads(check([sys.executable, "-I", assets / "bootstrap.py", "--project", project, "--cache", cache],
                              project, env, output=config_path))
    config_path = Path(config["configFile"])
    assert Path(config["pythonExecutable"]).resolve() == Path(sys.executable).resolve()
    assert config["pythonSha256"] == digest(Path(sys.executable))
    status_path = project / ".thoth" / "local" / "status.json"
    if Path(config["storageRoot"]).is_relative_to(project):
        raise AssertionError("Memory storage escaped its external boundary")
    def wizard(action, extra=(), suffix="", success=True, expected_exit=None):
        raw = check([config["nodeExecutable"], assets / "setup-project.mjs", action, config_path, *extra],
                    project, env, output=reports / (action + suffix + ".json"), expect_success=success, expected_exit=expected_exit)
        return json.loads(raw) if success or expected_exit is not None else None
    def inventory():
        return {str(f.relative_to(project)): digest(f) if f.is_file() else None for f in project.rglob("*")}

    original = inventory()
    plan = wizard("prepare")
    assert inventory() == original
    assert plan["status"] == "interview"
    interview = plan["template"]
    assert interview["numericFeedback"] == "inherit"
    if existing:
        interview["numericFeedback"] = "off"
    interview["summary"] = "Synthetic onboarding test for a garden journal, used by a home gardener."
    interview["intentSource"] = {"kind": "project-file", "path": "README.md"} if existing else None
    interview["hostEvidence"] = {
        "availability": "available", "compatibility": "compatible", "configuration": "not-required",
        "source": None,
        "summary": "Test-supplied delegation capability for fixture review. No model turn is requested."}
    for topic, guide in interview["documents"].items():
        if existing and topic == "project":
            guide.update(path="README.md", content=None)
        else:
            title = topic.replace("-", " ").title()
            guide["content"] = f"# {title}\n\nSmoke fixture for the garden journal's {topic} guide.\n"
    for capability in interview["procedureReviews"]:
        interview["procedureReviews"][capability] = f"Fixture review selects packaged {capability} for the garden journal."
    answer = reports / "interview.json"
    answer.write_text(json.dumps(interview), encoding="utf-8")
    for label, patch in [("missing", {}), ("unknown", {"availability": "unknown"}),
                         ("unavailable", {"availability": "unavailable"}), ("incompatible", {"compatibility": "incompatible"}),
                         ("unconfigured", {"configuration": "not-configured"})]:
        candidate = dict(interview["hostEvidence"], **patch)
        if label == "missing":
            del candidate["availability"]
        answer.write_text(json.dumps(dict(interview, hostEvidence=candidate)), encoding="utf-8")
        wizard("review", [answer], "-" + label, False)
        assert inventory() == original
    answer.write_text(json.dumps(interview), encoding="utf-8")
    preview = wizard("review", [answer])
    assert preview["status"] == "provisional" and preview["exercise"] == "not-run"
    assert preview["numericFeedback"] == interview["numericFeedback"]
    assert inventory() == original
    wizard("apply", [preview["previewDigest"]], "-provisional", False)
    assert inventory() == original
    if existing:
        (project / "README.md").write_text(existing_readme + "Changed before initialization.", encoding="utf-8")
        changed = inventory()
        wizard("initialize", [preview["previewDigest"]], "-stale", False)
        assert inventory() == changed
        (project / "README.md").write_text(existing_readme, encoding="utf-8")
        preview = wizard("review", [answer], "-current")
    reviewed = wizard("initialize", [preview["previewDigest"]])
    assert reviewed["numericFeedback"] == interview["numericFeedback"]
    assert reviewed["status"] == "reviewed" and len(reviewed["roles"]) == 11
    wizard("apply", ["0" * 64], "-unissued", False)
    assert not status_path.exists()
    assert not (project / ".thoth" / "render-manifest.json").exists()
    if existing:
        existing_readme += "The owner added this line after setup review.\n"
        (project / "README.md").write_text(existing_readme, encoding="utf-8")
        wizard("apply", [reviewed["reviewDigest"]], "-stale", False)
        assert not (project / ".thoth" / "render-manifest.json").exists()
        assert (project / "README.md").read_text(encoding="utf-8") == existing_readme
        preview = wizard("review", [answer], "-refreshed")
        reviewed = wizard("initialize", [preview["previewDigest"]], "-refreshed")
    assert not status_path.exists()
    installed = wizard("apply", [reviewed["reviewDigest"]])
    assert installed["status"] == "installed" and installed["memory"]["status"] == "ready"
    assert installed["statusSnapshot"]["status"] == "refreshed", installed["statusSnapshot"]
    assert installed["statusSnapshot"]["numericFeedback"] == ("off" if existing else "enabled"), installed["statusSnapshot"]
    local_status = json.loads(status_path.read_text(encoding="utf-8"))
    assert local_status["lastInstalledVersion"] == installed["installation"]["installedVersion"]
    seed_hash = installed["memory"]["sha256"]
    manifest_path = project / ".thoth" / "render-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert len(manifest["authorities"]) == 15
    for guide in manifest["authorities"]:
        assert (project / guide["path"]).is_file(), guide["path"]
    roles = list((project / ".thoth" / "agents").glob("*/ROLE.md"))
    assert len(roles) == 11
    prefixes = {'coordinator': '[𓂀 Vizier]', 'architect': '[📐 Architect]', 'researcher': '[🐪 Researcher]', 'designer': '[🎨 Designer]', 'developer': '[🔨 Builder]', 'qa': '[🔍 Inquisitor]', 'security': '[🛡️ Watchman]', 'documentation': '[📜 Archivist]', 'gatekeeper': '[🗝️ Gatekeeper]', 'scribe': '[🪶 Scribe]', 'sage': '[🦉 Sage]'}
    for charter in roles:
        prefix = prefixes[charter.parent.name]
        assert f"Use `{prefix}`" in charter.read_text(encoding="utf-8")
        for command in {charter.parent.name, prefix.split()[1][:-1].lower()} | ({"chief"} if charter.parent.name == "coordinator" else set()):
            skill = project / ".agents/skills" / ("thoth-" + command) / "SKILL.md"
            assert f"`{prefix}`" in skill.read_text(encoding="utf-8"), command
        for companion in ("GUIDANCE.md", "CHECKLISTS.md", "SKILLS.md"):
            assert charter.with_name(companion).stat().st_size > 0
        local = project / ".thoth/local/agents" / charter.parent.name
        assert (local / "LESSONS").is_dir()
        for view in ("MEMORY.md", "LEARNINGS.md", "PERFORMANCE.md"):
            assert (local / view).is_file()
    for key, name in {"coordinator":"Vizier", "developer":"Builder", "qa":"Inquisitor", "security":"Watchman", "documentation":"Archivist"}.items():
        assert (project / ".thoth/agents" / key / "ROLE.md").read_text(encoding="utf-8").splitlines()[0] == "# " + name
        assert "# " + name + " Performance" in (project / ".thoth/local/agents" / key / "PERFORMANCE.md").read_text(encoding="utf-8")
        for command in [key, name.lower()] + (["chief"] if key == "coordinator" else []):
            entry = project / ".agents/skills" / ("thoth-" + command)
            assert f"Respond as **{name}**" in (entry / "SKILL.md").read_text(encoding="utf-8")
            assert f"Thoth Role {name}" in (entry / "agents/openai.yaml").read_text(encoding="utf-8")
    record_id = installed["memory"]["recordId"]
    lesson = project / ".thoth" / "memory" / "lessons" / "scribe" / (record_id + ".md")
    assert digest(lesson) == seed_hash
    role_index = ".thoth/agents/scribe/LEARNINGS.md"
    assert role_index in (project / "LEARNINGS.md").read_text(encoding="utf-8")
    assert record_id in (project / role_index).read_text(encoding="utf-8")
    if existing:
        assert (project / "README.md").read_text(encoding="utf-8") == existing_readme
    def snapshot():
        return {file.relative_to(project): digest(file) for file in project.rglob("*") if file.is_file()}
    before = snapshot()
    repeat = wizard("prepare", suffix="-repeat")
    assert repeat["status"] == "installed" and repeat["memory"]["status"] in ("readable", "ready")
    assert before == snapshot(), "Repeat setup changed project files"
    if installed.get("documents", {}).get("status") == "checks-passed":
        guide = project / next(item["path"] for item in manifest["authorities"] if item["topic"] == "design")
        original = guide.read_bytes()
        guide.write_bytes(original + b"\n[Broken Source](missing-source.md)\n")
        broken = snapshot()
        diagnosed = wizard("prepare", suffix="-broken-document", expected_exit=1)
        assert diagnosed["status"] == "repair-needed"
        assert diagnosed["documents"]["status"] == "attention-required"
        assert any(item["code"] == "link-target-missing" for item in diagnosed["documents"]["findings"])
        assert diagnosed["memory"]["status"] in ("readable", "ready")
        assert broken == snapshot(), "Document diagnosis mutated project files"
        assert digest(lesson) == seed_hash, "Document diagnosis replaced learning"
        guide.write_bytes(original)
        repaired = wizard("prepare", suffix="-repaired-document")
        assert repaired["status"] == "installed" and repaired["documents"]["status"] == "checks-passed"
        assert before == snapshot(), "Document recheck changed retained project state"
    else:
        assert installed.get("documents", {}).get("status") == "not-checked", "Unexpected document coverage"
    assert (project / ".thoth/agents/sage/ROLE.md").is_file()
    assert "#automatic-sage-checkpoints" in (project / "AGENTS.md").read_text(encoding="utf-8")
    for method in ["specialist-methods","l2-invariant-check","l2-skill-trial","l2-recall-check","l2-visual-fidelity","l2-design-challenge","l2-regression-hunter"]:
        assert (project / f".agents/skills/thoth-goal/references/{method}.md").is_file()
    assert "## Automatic Sage Checkpoints" in (project / ".agents/skills/thoth-goal/references/coordination.md").read_text(encoding="utf-8")
    assert digest(project / ".agents/skills/thoth-sage/scripts/sage.py") == digest(assets.parents[1] / "thoth-sage/scripts/sage.py")
    assert digest(project / ".agents/skills/thoth-sage/scripts/council.py") == digest(assets.parents[1] / "thoth-sage/scripts/council.py")
    assert digest(project / ".agents/skills/thoth-sage/scripts/delegation.py") == digest(assets.parents[1] / "thoth-sage/scripts/delegation.py")
    assert digest(project / ".agents/skills/thoth-sage/scripts/scenarios.json") == digest(assets.parents[1] / "thoth-sage/scripts/scenarios.json")
    sage = [sys.executable, "-I", assets.parents[1] / "thoth-sage/scripts/sage.py"]
    assert json.loads(check([*sage, "status"], project, env))["automation"] == "on"
    prefs = json.loads(check([*sage, "wisdom", "--status"], project, env))
    assert prefs["sharing"] == ("unset" if existing else "on")
    assert prefs["meter"] == prefs["modelSource"] == "unset" and prefs["mode"] == "suggest"
    assert json.loads(check([*sage, "refresh-status"], project, env))["performanceProfiles"] == 11
    queue = json.loads(check([*sage, "academy"], project, env))
    assert "Specialist Mastery" in (project / "AGENTS.md").read_text(encoding="utf8")
    dashboard = project / ".thoth/local/mastery.html"
    assert all(word in dashboard.read_text(encoding="utf8") for word in ("Library of Thoth", "Specialists", "Academy", "Costs"))
    brief = check([*sage, "brief", "--role", "builder", "--task", "testing", "--risk", "security", "--assignment", "work", "--goal", "short"], project, env)
    assert len(brief.strip()) <= 2450 and json.loads(brief)["review"]["name"] == "Watchman"
    assert "Continuous Professional Development" in (project / "AGENTS.md").read_text(encoding="utf8")
    assert not json.loads(check([*sage, "academy", "--next"], project, env))["due"]
    def observe(role, trigger, key, *extra):
        return json.loads(check([*sage, "checkpoint", "--compact", "--goal", "short", "--id", key,
              "--trigger", trigger, "--role", role, "--task", "testing", "--model", "fixture",
              "--evidence", key, *extra], project, env))
    assert observe("builder", "correction", "fix", "--focus", "missing-test")["queued"] == 1
    assert "--roster" in (project / "AGENTS.md").read_text(encoding="utf8")
    assert json.loads(brief)["ledger"]["acceptance"]
    page = dashboard.read_text(encoding="utf8")
    for label in ("Tracked Work", "Last 30 Days", "All Time", "Collective Intelligence",
                  "Adaptive Coaching", "Final Correct", "Sage Recommendation"):
        assert label in page, f"Missing dashboard label {label}"
    assert page.count('class="next-step"') == 3
    assert 'Activity Over the Last 7 Days' not in page
    assert "Performance Ledger" in (project / "AGENTS.md").read_text(encoding="utf8")
    assert json.loads(check([*sage, "ledger", "status"], project, env))["open"] == ["work"]
    observe("builder", "task", "work", "--first-check", "pass", "--verification", "test", "--indicator", "regressions=0")
    ledger = json.loads(check([*sage, "ledger", "status"], project, env))
    assert not ledger["openCount"] and ledger["coverage"]["passes"] == ledger["coverage"]["started"] == 1
    assert "light-mode" in dashboard.read_text(encoding="utf8")
    closed=observe("vizier", "goal", "end", "--roster", "work")
    assert closed["retrospective"]["roles"]["developer"]["corrections"] == 1
    assert observe("vizier", "goal", "end", "--roster", "work")["replayed"]
    portfolio = json.loads(check([*sage, "wisdom", "--portfolio"], project.parent / "main", env))["participants"]
    assert portfolio["enrolled"] == portfolio["reporting"] == 1
    assert portfolio["roles"]["developer"]["tasks"] == 1
    assert len(queue["due"]) == 11 and all(len(item["cases"]) == 2 for item in queue["due"])
    for role in prefixes:
        report = (project / ".thoth/local/agents" / role / "PERFORMANCE.md").read_text(encoding="utf8")
        assert all(section in report for section in ("Individual Development Plan", "Practice Portfolio", "Academy of Thoth"))
    assert digest(lesson) == seed_hash
    print(f"{project.name}: 15 authority topics, eleven charters, saved and recalled Scribe record, preserved repeat.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--ref", help="Published GitHub commit")
    mode.add_argument("--skills", type=Path, help="Candidate skills directory")
    parser.add_argument("--installer", type=Path, help="Codex install-skill-from-github.py for --ref")
    parser.add_argument("--cache", type=Path, help="Optional verified bootstrap cache outside all fixtures")
    parser.add_argument("--parent", type=Path, help="Parent for saved smoke evidence")
    opt = parser.parse_args()
    if opt.ref and not opt.installer:
        parser.error("--ref requires --installer")
    base = Path(tempfile.mkdtemp(dir=opt.parent, prefix="thoth-managed-qa-")).resolve()
    print("Smoke evidence:", base, flush=True)
    home = base / "codex"
    home.mkdir()
    projects = [base / "empty project", base / "existing project"]
    # This authorizes only our test projects in this isolated test home.
    trust = "".join(f"[projects.{json.dumps(str(project))}]\ntrust_level='trusted'\n" for project in projects)
    (home / "config.toml").write_text(trust, encoding="utf-8")
    env = {key: value for key, value in os.environ.items() if key.upper() not in
           {"CODEX_HOME", "GH_TOKEN", "GITHUB_TOKEN", "OPENAI_API_KEY"}}
    env["CODEX_HOME"] = str(home)
    env["HOME"] = env["USERPROFILE"] = str(base)
    if opt.ref:
        names = sorted(p.parent.name for p in (Path(__file__).resolve().parents[1] / "skills").glob("*/SKILL.md"))
        check([sys.executable, opt.installer.resolve(), "--repo", "lancelarsen/ThothAI", "--ref", opt.ref,
               "--method", "download", "--path", *["skills/" + name for name in names]], base, env)
    else:
        shutil.copytree(opt.skills.resolve(), home / "skills")
        # Mirror the GitHub archive for a candidate checkout: this repository's
        # Git attributes store text with LF, including PowerShell source.
        for file in (home / "skills").rglob("*"):
            if file.is_file() and file.suffix.lower() in {".md", ".txt", ".ps1", ".py", ".mjs"}:
                file.write_bytes(file.read_bytes().replace(b"\r\n", b"\n"))
    expected = {p.parent.name for p in (Path(__file__).resolve().parents[1] / "skills").glob("*/SKILL.md")}
    assert {p.parent.name for p in (home / "skills").glob("*/SKILL.md")} == expected
    assets = home / "skills" / "thoth" / "scripts"
    # Opt in only in the synthetic user's Main, before either reviewed setup.
    owner = base / "main"
    owner.mkdir()
    sage = [sys.executable, "-I", home / "skills/thoth-sage/scripts/sage.py"]
    assert json.loads(check([*sage, "register-main"], owner, env))["main"]
    assert json.loads(check([*sage, "wisdom", "--status"], owner, env))["newProjects"] == "off"
    assert json.loads(check([*sage, "wisdom", "--new-projects", "on"], owner, env))["newProjects"] == "on"
    for existing, project in enumerate(projects):
        exercise(project, env, assets, (opt.cache or base / "cache").resolve(), existing)


if __name__ == "__main__":
    main()
