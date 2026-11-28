"""Verify the documented first-time GitHub install against a disposable Codex home."""
import argparse
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading
import time


def verify_files(repository, revision, destination):
    paths = subprocess.check_output(
        ["git", "ls-tree", "-r", "--name-only", "-z", revision, "--", "skills/"],
        cwd=repository,
    ).decode().rstrip("\0").split("\0")
    expected = {path.removeprefix("skills/") for path in paths}
    installed = {path.relative_to(destination).as_posix() for path in destination.rglob("*") if path.is_file()}
    if installed != expected:
        raise RuntimeError(f"Installed file inventory differs: {sorted(installed ^ expected)}")
    for path in paths:
        content = subprocess.check_output(["git", "cat-file", "blob", f"{revision}:{path}"], cwd=repository)
        if (destination / path.removeprefix("skills/")).read_bytes() != content:
            raise RuntimeError(f"Installed file differs from Git: {path}")


def verify_catalog(codex, project, environment, destination, names):
    messages = queue.Queue()
    with subprocess.Popen(
        [codex, "app-server", "--stdio"], cwd=project, env=environment,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        text=True, encoding="utf-8",
    ) as process:
        def read_output():
            for line in process.stdout:
                messages.put(json.loads(line))
            messages.put(None)

        threading.Thread(target=read_output, daemon=True).start()
        def send(message):
            process.stdin.write(json.dumps(message) + "\n")
            process.stdin.flush()

        def request(identifier, method, params):
            send({"id": identifier, "method": method, "params": params})
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                result = messages.get(timeout=max(0.01, deadline - time.monotonic()))
                if result is None:
                    raise RuntimeError("Codex closed the catalog connection")
                if result.get("id") == identifier:
                    if "error" in result:
                        raise RuntimeError(str(result["error"]))
                    return result["result"]
            raise TimeoutError(method)

        try:
            request(1, "initialize", {"clientInfo": {"name": "thoth_check", "version": "1"}})
            send({"method": "initialized", "params": {}})
            for identifier in range(2, 14):
                result = request(identifier, "skills/list", {"cwds": [str(project)], "forceReload": True})
                entry = result["data"][0]
                found = {skill["name"] for skill in entry["skills"]
                         if skill["enabled"] and skill["scope"] == "user"
                         and skill["name"] in names
                         and Path(skill["path"]).resolve() == destination / skill["name"] / "SKILL.md"}
                if found == names:
                    return
                time.sleep(0.5)
            raise RuntimeError(f"Skills missing from Codex catalog: {sorted(names - found)}")
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--installer", type=Path, required=True, help="Codex install-skill-from-github.py")
    parser.add_argument("--codex", type=Path, required=True, help="Codex executable")
    parser.add_argument("--ref", required=True, help="Published GitHub revision matching the source checkout")
    args = parser.parse_args()
    source = Path(__file__).resolve().parents[1] / "skills"
    names = {path.parent.name for path in source.glob("thoth*/SKILL.md")}
    if "thoth" not in names:
        raise RuntimeError("Missing main skill")
    with tempfile.TemporaryDirectory(prefix="thoth-github-") as temp:
        base = Path(temp).resolve()
        codex_home, project = base / "codex", base / "new-project"
        codex_home.mkdir()
        project.mkdir()
        environment = {key: value for key, value in os.environ.items()
                       if key.upper() not in {"CODEX_HOME", "GH_TOKEN", "GITHUB_TOKEN"}}
        environment["CODEX_HOME"] = str(codex_home)
        destination = codex_home / "skills"
        command = [sys.executable, str(args.installer.resolve()), "--repo", "lancelarsen/ThothAI",
                   "--ref", args.ref, "--method", "download", "--path",
                   *[f"skills/{name}" for name in sorted(names)]]
        subprocess.run(command, cwd=project, env=environment, check=True, timeout=120)
        verify_files(source.parent, args.ref, destination)
        verify_catalog(args.codex.resolve(), project, environment, destination, names)
        if list(project.iterdir()):
            raise RuntimeError("Installing user skills changed the project")
        print(f"Verified all {len(names)} full skill folders and enabled user skills in a new project.")


if __name__ == "__main__":
    main()
