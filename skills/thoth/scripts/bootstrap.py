"""Provision the audited Windows helper in the current user's application data."""
import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

SOURCE = "cb243371634aba94f1e6f0d40fb8bb3caecafa35"
SOURCE_SHA = "5bb2775cfec8e693129c2ea5f6c38ed33948a11d3907fe4546d2dae36deb742d"
NODE = "24.22.3"
CODEX_SHA = "cefea4ffee1fff04983a99c0dda99944d8b380e891e740a28b32f4b815a6e0b7"
ASSETS = {
    "source": (f"https://codeload.github.com/lancelarsen/ThothAI/zip/{SOURCE}", SOURCE_SHA),
    "node": (f"https://nodejs.org/dist/v{NODE}/node-v{NODE}-win-x64.zip",
             "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f"),
    "codex": ("https://github.com/openai/codex/releases/download/rust-v0.171.0/codex-x86_64-pc-windows-msvc.exe.zip",
              "3db356dcd1efdd946741fa7c543d772522777332a996322d325918d04ca01820"),
    "powershell": ("https://github.com/PowerShell/PowerShell/releases/download/v7.7.0/PowerShell-7.7.0-win-x64.zip",
                   "7c74e03b20a75b59715847439d046a6214b1863ee79b187872980f139bb4a05f"),
    "git": ("https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/MinGit-2.56.1-64-bit.zip",
            "4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd"),
}


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


def ordinary(path):
    if not path.is_absolute() or not re.fullmatch("[A-Za-z]:", path.drive) or path == Path(path.anchor):
        raise ValueError(f"Expected a local directory below a drive root: {path}")
    for part in [path, *path.parents]:
        if part.exists() and part.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError(f"Linked path is unsupported: {part}")
    return path.resolve()


def separate(a, b):
    if a.is_relative_to(b) or b.is_relative_to(a):
        raise ValueError(f"These roots must be separate: {a}, {b}")


def download(name, scratch, dest, downloads):
    url, expected = ASSETS[name]
    print(f"Preparing {name} from {url}", file=sys.stderr, flush=True)
    archive = downloads / (expected + ".zip")
    if not archive.exists():
        temporary = scratch / (name + ".zip")
        with urllib.request.urlopen(url, timeout=90) as response, temporary.open("xb") as stream:
            shutil.copyfileobj(response, stream, 1024 * 1024)
        if digest(temporary) != expected:
            raise ValueError(f"Downloaded archive checksum mismatch for {name}")
        try:
            temporary.rename(archive)
        except FileExistsError:
            pass
    ordinary(archive)
    if digest(archive) != expected:
        raise ValueError(f"Checksum mismatch for {name}")
    with zipfile.ZipFile(archive) as zipped:
        zipped.extractall(dest)


def inventory(root):
    result = {}
    for parent, dirs, files in os.walk(root):
        for name in dirs + files:
            path = Path(parent, name)
            if path.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError(f"Linked helper file: {path}")
        for name in files:
            path = Path(parent, name)
            result[path.relative_to(root).as_posix()] = digest(path)
    return result


def installed_tool(name):
    program_files = Path(os.environ["ProgramFiles"])
    for folder in os.get_exec_path():
        candidate = Path(folder, name)
        if not candidate.is_absolute() or not candidate.is_file():
            continue
        candidate = candidate.resolve()
        if not candidate.is_relative_to(program_files):
            continue
        # AppX and multiply linked executables cannot satisfy the helper's file identity check.
        if candidate.stat().st_nlink == 1 and "windowsapps" not in {p.lower() for p in candidate.parts}:
            return candidate
    return None


def run(args, cwd, env):
    subprocess.run(args, cwd=cwd, env=env, check=True, stdout=sys.stderr)


def catalog_pin(node, helper, entry, env):
    result = subprocess.run([node, entry, "sync", "catalog", "--json"], cwd=helper, env=env,
                            stdout=subprocess.PIPE, check=False)
    if result.returncode:
        raise ValueError("Helper catalog verification failed: " + result.stdout.decode(errors="replace")[:2000])
    report = json.loads(result.stdout)
    if report.get("action") != "catalog" or not report.get("catalogDigest"):
        raise ValueError("The provisioned helper catalog did not pass verification")
    return report["helperPin"]["digest"]


def prepare(scratch, release, env, downloads):
    ready = scratch / "ready"
    payload = ready / "payload"
    payload.mkdir(parents=True)
    download("source", scratch, scratch / "source", downloads)
    download("node", scratch, scratch / "runtime", downloads)
    runtime = scratch / "runtime" / f"node-v{NODE}-win-x64"
    node = runtime / "node.exe"
    source = scratch / "source" / f"ThothAI-{SOURCE}"
    npm = runtime / "node_modules/npm/bin/npm-cli.js"
    config = scratch / "empty.npmrc"
    config.touch()
    npm_args = ["--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org",
                f"--userconfig={config}", f"--cache={scratch / 'npm-cache'}"]
    run([node, npm, "ci", "--include=dev", *npm_args], source, env)
    run([node, "node_modules/typescript/bin/tsc", "-p", "tsconfig.json"], source, env)
    run([node, npm, "prune", "--omit=dev", *npm_args], source, env)
    helper = payload / "helper"
    helper.mkdir()
    for member in ["package.json", "node_modules", *json.loads((source/"package.json").read_text())["files"]]:
        src, dest = source / member, helper / member
        dest.parent.mkdir(exist_ok=True, parents=True)
        if src.is_dir():
            shutil.copytree(src, dest)
        else:
            shutil.copyfile(src, dest)
    shutil.copyfile(node, payload / "node.exe")
    catalog_pin(payload / "node.exe", helper, helper / "dist/packages/cli/src/main.js", env)
    download("codex", scratch, scratch / "codex", downloads)
    codex_files = list((scratch / "codex").rglob("*.exe"))
    matches = [p for p in codex_files if digest(p) == CODEX_SHA]
    if len(matches) != 1:
        raise ValueError("Codex release does not contain the reviewed executable")
    shutil.copyfile(matches[0], payload / "codex.exe")
    for key, name in (("powershell","pwsh.exe"), ("git","git.exe")):
        if installed_tool(name) is None:
            download(key, scratch, payload / key, downloads)
    (ready / "inventory.json").write_text(json.dumps(inventory(payload)), encoding="utf-8")
    try:
        ready.rename(release)
    except OSError:
        if not release.is_dir():
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--cache", type=Path)
    args = parser.parse_args()
    if os.name != "nt" or platform.machine().upper() not in {"AMD64", "X86_64"}:
        raise ValueError("Managed setup currently requires Windows x64")
    project = ordinary(args.project)
    cache = ordinary(args.cache or Path(os.environ["LOCALAPPDATA"], "Thoth"))
    codex_home = ordinary(Path(os.environ.get("CODEX_HOME", str(Path.home()/".codex"))))
    separate(cache, project)
    separate(codex_home, project)
    if not project.is_dir():
        raise ValueError("Open the intended project directory before setup")
    releases = ordinary(cache / "releases")
    releases.mkdir(parents=True, exist_ok=True)
    downloads = ordinary(cache / "downloads")
    downloads.mkdir(parents=True, exist_ok=True)
    release = ordinary(releases / f"win-x64-{SOURCE}-{NODE}-1")
    env = {k:v for k,v in os.environ.items()
           if not k.upper().startswith(("NODE_", "NPM_CONFIG_"))}
    if not release.exists():
        with tempfile.TemporaryDirectory(prefix=".preparing-", dir=releases) as scratch:
            prepare(Path(scratch), release, env, downloads)
    payload = ordinary(release / "payload")
    if json.loads((release / "inventory.json").read_text(encoding="utf-8")) != inventory(payload):
        raise ValueError("Cached helper changed. Preserve the cache and diagnose before retrying")
    node = payload / "node.exe"
    helper = payload / "helper"
    entry = helper / "dist/packages/cli/src/main.js"
    ps = payload / "powershell/pwsh.exe"
    git = payload / "git/cmd/git.exe"
    ps = ps if ps.is_file() else installed_tool("pwsh.exe")
    git = git if git.is_file() else installed_tool("git.exe")
    if not ps or not git:
        raise ValueError("Previously selected system tools are unavailable")
    pin = catalog_pin(node, helper, entry, env)
    key = hashlib.sha256(str(project).lower().encode()).hexdigest()[:24]
    storage = ordinary(cache / "projects" / key / "storage")
    storage.mkdir(parents=True, exist_ok=True)
    config = dict(schemaVersion=1, sourceCommit=SOURCE, nodeExecutable=str(node), helperRoot=str(helper),
        entrypoint=str(entry), pinDigest=pin, powershellExecutable=str(ps),
        gitExecutable=str(git), codexExecutable=str(payload/"codex.exe"), codexHome=str(codex_home),
        projectRoot=str(project), storageRoot=str(storage), projectId="project-"+key, checkoutId="checkout-"+key,
        nativePrefix=["--native-powershell",str(ps),"--native-powershell-sha256",digest(ps),
                      "--native-git",str(git),"--native-git-sha256",digest(git)])
    encoded = json.dumps(config, indent=2).encode("utf-8")
    config_dir = ordinary(cache / "projects" / key / "bindings")
    config_dir.mkdir(parents=True, exist_ok=True)
    config_path = config_dir / (hashlib.sha256(encoded).hexdigest() + ".json")
    if config_path.exists():
        if config_path.is_symlink() or config_path.read_bytes() != encoded:
            raise ValueError("The saved bootstrap binding changed")
    else:
        with tempfile.NamedTemporaryFile(dir=config_dir, delete=False) as stage:
            stage.write(encoded)
        try:
            os.rename(stage.name, config_path)
        except FileExistsError:
            if config_path.read_bytes() != encoded:
                raise ValueError("The concurrent bootstrap binding differs")
        finally:
            Path(stage.name).unlink(missing_ok=True)
    print(json.dumps(dict(config, configFile=str(config_path))))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        sys.exit(f"Thoth bootstrap failed: {error}")
