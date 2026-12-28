"""Rename one existing managed Windows checkout. Run from outside both roots."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("trusted_bootstrap", HERE / "bootstrap.py")
boot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boot)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(command, cwd=HERE):
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("NODE_", "NPM_CONFIG_"))}
    process = subprocess.run(command, cwd=cwd, env=env, capture_output=True, encoding="utf-8")
    if process.returncode:
        raise ValueError((process.stderr or process.stdout or "Operation failed")[:1500])
    return json.loads(process.stdout)


def bootstrap(path):
    return run([sys.executable, "-I", "-B", HERE / "bootstrap.py", "--project", path])


def helper(config, arguments):
    return run([config["nodeExecutable"], config["entrypoint"], *config["nativePrefix"],
                *arguments, "--json"], config["helperRoot"])


def folder(old, new, replace, identity=None):
    flags = ["--replace-junction"] if replace else []
    if identity:
        flags.extend(["--apply", "--expected-identity", identity])
    return run([sys.executable, "-I", "-B", HERE / "rename-folder.py",
                "--source", old, "--destination", new, *flags])


def command(config, old, new):
    return ["rename", "--project", old, "--destination", new, "--storage", config["storageRoot"],
            "--project-id", config["projectId"], "--checkout-id", config["checkoutId"]]


def record_file(old, new):
    key = hashlib.sha256(json.dumps([str(old), str(new)]).encode()).hexdigest()
    return boot.rename_file(new).parent / ("operation-" + key + ".json")


def save_once(path, intent):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    boot.ordinary(path.parent)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(json.dumps(intent, sort_keys=True).encode())
        f.flush()
        os.fsync(f.fileno())
    try:
        os.rename(f.name, path)  # Windows rejects an occupied name.
    except FileExistsError:
        require(read_intent(path) == intent, "A different rename intent exists. Inspect it before continuing.")
    finally:
        Path(f.name).unlink(missing_ok=True)


def read_intent(path):
    boot.ordinary(path)
    require(path.is_file() and path.stat().st_nlink == 1 and path.stat().st_size < 65536, "Invalid private rename intent")
    return json.loads(path.read_bytes())


def execute(args):
    old, new = args.source, args.destination
    require(sys.platform == "win32", "Windows only")
    require(old.is_absolute() and new.is_absolute() and old.parent == new.parent and old != new
            and ".." not in old.parts + new.parts, "Specify distinct absolute sibling paths")
    for root in (old, new):
        boot.separate(root, HERE)
        boot.separate(root, Path.cwd())
    path = record_file(old, new)
    if args.resume:
        intent = read_intent(path)
        require(not os.path.lexists(old), "Source still exists. Review the original move before continuing.")
    else:
        check = folder(old, new, args.replace_junction)
        require(check["status"] == "ready", "Folder not ready")
        origin = boot.project_origin(old, boot.default_cache())
        storage = boot.default_cache() / "projects" / boot.project_key(origin) / "storage"
        require((storage / "vault" / "state.sqlite3").is_file(), "No existing private store")
        config = bootstrap(old)
        receipt = boot.prepare_rename(config, new)
        review = helper(config, command(config, old, new))
        require(review["status"] == "reviewed" and review["rootIdentity"] == check["identity"], "Checkout changed")
        require(review["installedPin"] == config["pinDigest"], "Update the project with this helper before renaming")
        intent = dict(receipt=receipt, review=review)
        if not args.apply:
            return dict(status="ready", review=review, junction=check["junction"])
        require(review["reviewDigest"] == args.apply, "Run a fresh review before moving")
        save_once(path, intent)
        moved = folder(old, new, args.replace_junction, review["rootIdentity"])
        require(moved["status"] == "renamed", "Check the physical move before resuming")
    receipt, review = intent["receipt"], intent["review"]
    require(receipt["previousRoot"] == str(old) and receipt["projectRoot"] == str(new), "Intent path mismatch")
    boot.rename_pair(receipt, "projectRoot")
    # Reserve the original storage and Sage identity before any bootstrap at
    # the new name. If interrupted, resume with this same intent, never setup.
    boot.commit_rename(receipt)
    config = bootstrap(new)
    require(config["pinDigest"] == review["installedPin"], "Resume with the original rename release")
    result = helper(config, command(config, old, new) + ["--apply-review", review["reviewDigest"]])
    require(result == dict(review, status="renamed"), "Rename receipt mismatch")
    doctor = helper(config, ["doctor", "--project", new, "--storage", config["storageRoot"], "--documents"])
    require(doctor["acceptableForExit"] and doctor["diagnosis"]["status"] == "healthy", "Run Doctor before continuing")
    return dict(status="verified", project=str(new), projectId=result["projectId"],
                checkoutId=result["checkoutId"], binding=config["configFile"], receipt=str(path))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    parser.add_argument("--replace-junction", action="store_true")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", metavar="REVIEW_DIGEST")
    mode.add_argument("--resume", action="store_true")
    try:
        print(json.dumps(execute(parser.parse_args())))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        sys.exit(f"Rename incomplete: {exc}. If the folder moved, retry with the same paths and --resume.")
