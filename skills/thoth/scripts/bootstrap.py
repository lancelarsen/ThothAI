"""Provision Thoth in per-user storage using the current platform's native tools."""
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
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path

SOURCE = "e604632049b4ed8d3e3f9b286a018644f7b2aecf"
SOURCE_SHA = "873f59279d45dd60be7e27f1ad35c2e1d9e53eed39ba60992b3d76f4af2ee105"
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


def platform_target(system=None, machine=None):
    system = system or platform.system()
    machine = (machine or platform.machine()).lower()
    architecture = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(machine)
    operating_system = {"Windows": "win", "Darwin": "darwin", "Linux": "linux"}.get(system)
    if not operating_system or not architecture:
        raise ValueError(f"No compatible helper runtime for {system} {machine}")
    return operating_system, architecture


def default_cache(system=None, environment=None, home=None):
    system = system or platform.system()
    environment = os.environ if environment is None else environment
    home = Path.home() if home is None else home
    if system == "Windows":
        return Path(environment["LOCALAPPDATA"], "Thoth")
    if system == "Darwin":
        return home / "Library" / "Application Support" / "Thoth"
    data_home = Path(environment.get("XDG_DATA_HOME", str(home / ".local" / "share")))
    if not data_home.is_absolute():
        raise ValueError("XDG_DATA_HOME must be an absolute path")
    return data_home / "thoth"


def linked(path):
    metadata = path.lstat()
    return stat.S_ISLNK(metadata.st_mode) or bool(
        getattr(metadata, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


def ordinary(path):
    if not path.is_absolute() or path == Path(path.anchor):
        raise ValueError(f"Expected an absolute path below a filesystem root: {path}")
    if os.name == "nt" and not re.fullmatch("[A-Za-z]:", path.drive):
        raise ValueError(f"Expected a local drive path: {path}")
    for part in [path, *path.parents]:
        if part.is_symlink() or (part.exists() and linked(part)):
            raise ValueError(f"Linked path is unsupported: {part}")
    return path.resolve()


def separate(a, b):
    if a.is_relative_to(b) or b.is_relative_to(a):
        raise ValueError(f"These roots must be separate: {a}, {b}")


def project_key(root):
    # Match the original bootstrap formula, including Windows case handling.
    return hashlib.sha256((str(root).lower() if os.name == "nt" else str(root)).encode()).hexdigest()[:24]


def rename_file(root):
    directory = Path.home() / ".thoth-sage" / "renames"
    separate(root, directory)
    ordinary(directory)
    return directory / (hashlib.sha256(os.path.normcase(str(root)).encode()).hexdigest() + ".json")


def read_rename(root):
    path = rename_file(root)
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if linked(path) or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 16384:
        raise ValueError("Unsafe project rename receipt")
    with path.open("rb") as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            raise ValueError("Project rename receipt changed")
        data = json.loads(stream.read(16385))
    if not isinstance(data, dict) or type(data.get("schemaVersion")) is not int or not isinstance(data.get("originalRoot"), str):
        raise ValueError("Invalid project rename receipt")
    return data


def rename_record(root, origin, storage, identity):
    key = project_key(origin)
    if (root.parent != origin.parent or not root.name or not origin.name
            or ".." in root.parts or ".." in origin.parts or not root.is_absolute()
            or storage.parts[-3:] != ("projects", key, "storage")
            or ordinary(storage) != storage or not storage.is_dir()):
        raise ValueError("Invalid project rename scope or missing private storage")
    separate(root, storage)
    return dict(schemaVersion=1, originalRoot=str(origin), projectRoot=str(root),
                device=str(identity.st_dev), inode=str(identity.st_ino),
                projectId="project-"+key, checkoutId="checkout-"+key, storageRoot=str(storage))


def project_origin(root, cache):
    saved = read_rename(root)
    if saved is None:
        return root
    origin = Path(saved["originalRoot"])
    storage = cache / "projects" / project_key(origin) / "storage"
    if saved != rename_record(root, origin, storage, root.stat()):
        raise ValueError("This path belongs to another checkout or private storage")
    return origin


def prepare_rename(config, destination):
    """Prepare private continuity data before the native same-parent move."""
    root, storage = ordinary(Path(config["projectRoot"])), ordinary(Path(config["storageRoot"]))
    origin = project_origin(root, storage.parents[2])
    data = rename_record(root, origin, storage, root.stat())
    if any(config[k] != data[k] for k in ("projectId", "checkoutId", "storageRoot", "projectRoot")):
        raise ValueError("The bootstrap binding does not match the checkout")
    destination = Path(destination)
    if destination.parent != root.parent or not destination.name or destination == root or ".." in destination.parts:
        raise ValueError("Choose a distinct name under the same parent")
    # Never follow a destination junction here. The native mover verifies it separately.
    if read_rename(destination) is not None:
        raise ValueError("The new name has a prior project rename receipt")
    if (storage.parents[1] / project_key(destination)).exists():
        raise ValueError("The new name already has private bootstrap state")
    return dict(data, previousRoot=str(root), projectRoot=str(destination))


def publish_rename(root, data):
    path = rename_file(root)
    path.parent.parent.mkdir(mode=0o700, exist_ok=True)
    path.parent.mkdir(mode=0o700, exist_ok=True)
    ordinary(path.parent)
    encoded = json.dumps(data, sort_keys=True).encode()
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stage:
        stage.write(encoded)
        stage.flush()
        os.fsync(stage.fileno())
    try:
        try:
            if os.name == "nt":
                os.rename(stage.name, path)
            else:
                os.link(stage.name, path)
        except FileExistsError:
            pass
    finally:
        Path(stage.name).unlink(missing_ok=True)
    if read_rename(root) != data:
        raise ValueError("Conflicting private project rename receipt")
    return path


def rename_pair(receipt, live):
    previous, current = Path(receipt["previousRoot"]), Path(receipt["projectRoot"])
    origin, storage = Path(receipt["originalRoot"]), Path(receipt["storageRoot"])
    actual = ordinary(Path(receipt[live]))
    if not actual.is_dir() or str(actual) != receipt[live] or previous == current:
        raise ValueError("Invalid live checkout for rename")
    identity = actual.stat()
    before = rename_record(previous, origin, storage, identity)
    after = rename_record(current, origin, storage, identity)
    if dict(after, previousRoot=str(previous)) != receipt:
        raise ValueError("The moved checkout differs from the prepared identity")
    return before, after


def commit_rename(receipt):
    """Publish only after the caller has verified the native transaction."""
    before, after = rename_pair(receipt, "projectRoot")
    # Reserve every historical name against accidental reuse with another directory.
    publish_rename(Path(before["projectRoot"]), before)
    return publish_rename(Path(after["projectRoot"]), after)


def cancel_rename(receipt):
    """Undo the destination registration after a verified physical rollback."""
    _, after = rename_pair(receipt, "previousRoot")
    current = Path(after["projectRoot"])
    saved = read_rename(current)
    if saved is not None:
        if saved != after:
            raise ValueError("Conflicting private project rename receipt")
        rename_file(current).unlink()


def extract_archive(archive, dest):
    dest.mkdir(parents=True, exist_ok=True)
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as zipped:
            for member in zipped.infolist():
                relative = Path(member.filename)
                if member.filename.startswith("/") or relative.is_absolute() or ".." in relative.parts or "\\" in member.filename or ":" in member.filename:
                    raise ValueError("Archive contains an unsafe member path")
                if stat.S_ISLNK(member.external_attr >> 16):
                    raise ValueError("Archive contains a symbolic link")
            zipped.extractall(dest)
        return
    with tarfile.open(archive, "r:*") as packed:
        for member in packed.getmembers():
            relative = Path(member.name)
            if member.name.startswith("/") or relative.is_absolute() or ".." in relative.parts or "\\" in member.name or ":" in member.name:
                raise ValueError("Archive contains an unsafe member path")
            # Node archives include npm executable symlinks. The bootstrap uses the
            # actual npm-cli.js file and never needs to extract those links.
            if member.issym() or member.islnk():
                continue
            if member.isdir():
                (dest / relative).mkdir(parents=True, exist_ok=True)
            elif member.isfile():
                target = dest / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                with packed.extractfile(member) as source, target.open("xb") as output:
                    shutil.copyfileobj(source, output)
                target.chmod(member.mode & 0o777)
            else:
                raise ValueError("Archive contains an unsupported special file")


def download(name, scratch, dest, downloads, asset=None):
    url, expected = asset or ASSETS[name]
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
    extract_archive(archive, dest)


def inventory(root):
    result = {}
    for parent, dirs, files in os.walk(root):
        for name in dirs + files:
            path = Path(parent, name)
            if linked(path):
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


def unix_tool(name, project, explicit=None):
    selected = explicit or shutil.which(name)
    if not selected:
        raise ValueError(f"Required {name} executable is unavailable. Install it or provide its explicit path.")
    candidate = Path(selected).resolve(strict=True)
    ordinary(candidate)
    if not candidate.is_file() or not os.access(candidate, os.X_OK) or candidate.is_relative_to(project):
        raise ValueError(f"Select an executable {name} outside the target project: {candidate}")
    if candidate.stat().st_nlink != 1:
        raise ValueError(f"Select a singly linked {name} executable: {candidate}")
    return candidate


def node_archive(system, architecture):
    filename = f"node-v{NODE}-{system}-{architecture}.tar.gz"
    url = f"https://nodejs.org/dist/v{NODE}/"
    with urllib.request.urlopen(url + "SHASUMS256.txt", timeout=90) as response:
        checksums = response.read(1024 * 1024).decode("ascii")
    matches = [line.split()[0] for line in checksums.splitlines()
               if len(line.split()) == 2 and line.split()[1] == filename]
    if len(matches) != 1 or not re.fullmatch("[a-f0-9]{64}", matches[0]):
        raise ValueError(f"Official Node checksum is unavailable for {filename}")
    return url + filename, matches[0]


def source_snapshot(source, destination):
    shutil.copytree(source, destination, ignore=shutil.ignore_patterns(
        ".git", ".thoth", "node_modules", "work", "dist", "__pycache__"), symlinks=True)
    inventory(destination)
    return destination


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


def prepare_unix(scratch, release, env, downloads, source_root, source_id, system, architecture):
    ready = scratch / "ready"
    payload = ready / "payload"
    payload.mkdir(parents=True)
    source = source_snapshot(source_root, scratch / "source")
    if source_identity(source) != source_id:
        raise ValueError("The selected source changed while preparing the helper; retry from a stable source tree")
    # Unix provisioning remains an explicit source-checkout path pending native
    # qualification. Record the full identity of that selected source.
    download("node", scratch, scratch / "runtime", downloads, node_archive(system, architecture))
    runtime = scratch / "runtime" / f"node-v{NODE}-{system}-{architecture}"
    node = runtime / "bin/node"
    npm = runtime / "lib/node_modules/npm/bin/npm-cli.js"
    config = scratch / "empty.npmrc"
    config.touch()
    npm_args = ["--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org",
                f"--userconfig={config}", f"--cache={scratch / 'npm-cache'}"]
    build_env = dict(env, PATH=str(node.parent) + os.pathsep + env.get("PATH", ""))
    run([node, npm, "ci", "--include=dev", *npm_args], source, build_env)
    run([node, "node_modules/typescript/bin/tsc", "-p", "tsconfig.json"], source, build_env)
    run([node, npm, "prune", "--omit=dev", *npm_args], source, build_env)
    helper = payload / "helper"
    helper.mkdir()
    for member in ["package.json", "node_modules", *json.loads((source / "package.json").read_text())["files"]]:
        src, dest = source / member, helper / member
        dest.parent.mkdir(exist_ok=True, parents=True)
        if src.is_dir():
            shutil.copytree(src, dest)
        else:
            shutil.copy2(src, dest)
    shutil.copy2(node, payload / "node")
    (ready / "inventory.json").write_text(json.dumps(inventory(payload)), encoding="utf-8")
    try:
        ready.rename(release)
    except OSError:
        if not release.is_dir():
            raise


def source_identity(source):
    result = {}
    excluded = {".git", ".thoth", "node_modules", "work", "dist", "__pycache__"}
    for parent, directories, files in os.walk(source):
        directories[:] = sorted(name for name in directories if name not in excluded)
        for name in directories + files:
            if linked(Path(parent, name)):
                raise ValueError(f"Linked source member: {Path(parent, name)}")
        for name in sorted(files):
            path = Path(parent, name)
            result[path.relative_to(source).as_posix()] = digest(path)
    return hashlib.sha256(json.dumps(result, sort_keys=True).encode()).hexdigest()


def codex_identity(executable, environment):
    before = digest(executable)
    version = subprocess.run([executable, "--version"], env=environment,
                             capture_output=True, text=True, check=True, timeout=15).stdout.strip()
    if version != "codex-cli 0.171.0" or digest(executable) != before:
        raise ValueError("Select an unchanged native Codex CLI 0.171.0 executable for this helper version")
    return before, "0.171.0"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--source-root", type=Path, help="Explicit trusted current Thoth source for Unix provisioning")
    parser.add_argument("--codex-executable", type=Path, help="Explicit native Codex CLI executable outside the project")
    parser.add_argument("--git-executable", type=Path)
    args = parser.parse_args()
    system, architecture = platform_target()
    windows = system == "win"
    if windows and architecture != "x64":
        raise ValueError("This bootstrap's Windows native helper requires an x64 runtime")
    if windows and any([args.source_root, args.codex_executable, args.git_executable]):
        raise ValueError("Explicit source and tool overrides are currently supported by the Unix bootstrap")
    project = ordinary(args.project if windows else args.project.resolve(strict=True))
    cache_path = args.cache or default_cache()
    home_path = Path(os.environ.get("CODEX_HOME", str(Path.home()/".codex")))
    cache = ordinary(cache_path if windows else cache_path.resolve())
    codex_home = ordinary(home_path if windows else home_path.resolve())
    separate(cache, project)
    separate(codex_home, project)
    if not project.is_dir():
        raise ValueError("Open the intended project directory before setup")
    origin = project_origin(project, cache)
    releases = ordinary(cache / "releases")
    releases.mkdir(parents=True, exist_ok=True)
    downloads = ordinary(cache / "downloads")
    downloads.mkdir(parents=True, exist_ok=True)
    env = {k:v for k,v in os.environ.items()
           if not k.upper().startswith(("NODE_", "NPM_CONFIG_"))}
    source_root = None
    source_id = SOURCE
    if not windows:
        source_root = ordinary((args.source_root or Path(__file__).resolve().parents[3]).resolve())
        if not (source_root / "package.json").is_file() or not (source_root / "packages/filesystem/native/posix").is_dir():
            raise ValueError("Unix provisioning requires an explicit trusted source checkout pending native qualification. Supply --source-root with Thoth source containing the Unix backend.")
        separate(source_root, cache)
        separate(source_root, project)
        source_id = source_identity(source_root)
        python = unix_tool("python3", project, Path(sys.executable))
        git = unix_tool("git", project, args.git_executable)
        codex = unix_tool("codex", project, args.codex_executable)
        codex_sha, codex_version = codex_identity(codex, env)
    release = ordinary(releases / f"{system}-{architecture}-{source_id}-{NODE}-1")
    if not release.exists():
        with tempfile.TemporaryDirectory(prefix=".preparing-", dir=releases) as scratch:
            if windows:
                prepare(Path(scratch), release, env, downloads)
            else:
                prepare_unix(Path(scratch), release, env, downloads, source_root, source_id, system, architecture)
    payload = ordinary(release / "payload")
    if json.loads((release / "inventory.json").read_text(encoding="utf-8")) != inventory(payload):
        raise ValueError("Cached helper changed. Preserve the cache and diagnose before retrying")
    node = payload / ("node.exe" if windows else "node")
    helper = payload / "helper"
    entry = helper / "dist/packages/cli/src/main.js"
    if windows:
        ps = payload / "powershell/pwsh.exe"
        git = payload / "git/cmd/git.exe"
        ps = ps if ps.is_file() else installed_tool("pwsh.exe")
        git = git if git.is_file() else installed_tool("git.exe")
        if not ps or not git:
            raise ValueError("Previously selected system tools are unavailable")
        codex = payload / "codex.exe"
    pin = catalog_pin(node, helper, entry, env)
    key = project_key(origin)
    storage = ordinary(cache / "projects" / key / "storage")
    storage.mkdir(parents=True, exist_ok=True)
    config = dict(schemaVersion=1 if windows else 2, nodeExecutable=str(node), helperRoot=str(helper),
        entrypoint=str(entry), pinDigest=pin, gitExecutable=str(git), codexExecutable=str(codex),
        codexHome=str(codex_home), projectRoot=str(project), storageRoot=str(storage),
        projectId="project-"+key, checkoutId="checkout-"+key)
    if origin != project:
        config.update(originalRoot=str(origin))
    if windows:
        # Status refresh is optional. Never fall back to a project-local Python or PATH.
        try:
            interpreter = unix_tool("python", project, Path(sys.executable))
            config.update(pythonExecutable=str(interpreter), pythonSha256=digest(interpreter))
        except (OSError, ValueError):
            pass
        config.update(sourceCommit=SOURCE, powershellExecutable=str(ps),
            nativePrefix=["--native-powershell",str(ps),"--native-powershell-sha256",digest(ps),
                          "--native-git",str(git),"--native-git-sha256",digest(git)])
    else:
        config.update(sourceDigest=source_id, sourceRoot=str(source_root), pythonExecutable=str(python), pythonSha256=digest(python),
            codexSha256=codex_sha, codexVersion=codex_version,
            nativePrefix=["--native-python",str(python),"--native-python-sha256",digest(python),
                          "--native-git",str(git),"--native-git-sha256",digest(git),
                          "--native-codex",str(codex),"--native-codex-sha256",codex_sha,
                          "--native-codex-version",codex_version])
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
            if windows:
                os.rename(stage.name, config_path)
            else:
                # A hard-link publication fails when the name is occupied, unlike
                # Unix rename, which would replace a concurrently created binding.
                os.link(stage.name, config_path)
        except FileExistsError:
            if config_path.is_symlink() or config_path.read_bytes() != encoded:
                raise ValueError("The concurrent bootstrap binding differs")
        finally:
            Path(stage.name).unlink(missing_ok=True)
    print(json.dumps(dict(config, configFile=str(config_path))))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile, tarfile.TarError) as error:
        sys.exit(f"Thoth bootstrap failed: {error}")
