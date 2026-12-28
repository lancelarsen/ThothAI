"""Guarded same-parent rename for the Windows Thoth relocation coordinator.

Run outside the project. No vault or configuration changes are performed here.
"""
import argparse
from contextlib import ExitStack, contextmanager
import ctypes as ct
from ctypes import wintypes as wt
import json
import os
from pathlib import Path
import re
import struct
import sys
import uuid


DELETE = 0x10000
ATTRIBUTES = 0x80
LIST_DIRECTORY = 0x01
OPEN_REPARSE_DIRECTORY = 0x02200000
DIRECTORY = 0x10
REPARSE = 0x400
MOUNT_POINT = 0xA0000003
GET_REPARSE_POINT = 0x900A8


def kernel(name, result, *args):
    fn = getattr(ct.WinDLL("kernel32", use_last_error=True), name)
    fn.argtypes = args
    fn.restype = result
    return fn


if os.name == "nt":
    open_file = kernel("CreateFileW", wt.HANDLE, wt.LPCWSTR, wt.DWORD, wt.DWORD,
                       wt.LPVOID, wt.DWORD, wt.DWORD, wt.HANDLE)
    close = kernel("CloseHandle", wt.BOOL, wt.HANDLE)
    get_info = kernel("GetFileInformationByHandleEx", wt.BOOL, wt.HANDLE, ct.c_int, wt.LPVOID, wt.DWORD)
    set_info = kernel("SetFileInformationByHandle", wt.BOOL, wt.HANDLE, ct.c_int, wt.LPVOID, wt.DWORD)
    full_name = kernel("GetFinalPathNameByHandleW", wt.DWORD, wt.HANDLE, wt.LPWSTR, wt.DWORD, wt.DWORD)
    control = kernel("DeviceIoControl", wt.BOOL, wt.HANDLE, wt.DWORD, wt.LPVOID,
                     wt.DWORD, wt.LPVOID, wt.DWORD, ct.POINTER(wt.DWORD), wt.LPVOID)


def check(success):
    if not success:
        raise ct.WinError(ct.get_last_error())


def ordinary_name(raw):
    name = raw.replace("/", "\\")
    path = Path(name)
    if (not re.fullmatch(r"[a-zA-Z]:", path.drive) or not path.is_absolute()
            or not path.name or str(path) != name or ".." in path.parts):
        raise ValueError("Expected a normalized absolute Windows directory on a local drive")
    for part in path.parts[1:]:
        if (part.endswith((".", " ")) or re.search(r'[\x00-\x1f<>:"|?*]', part)
                or re.fullmatch(r"(?:con|aux|prn|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\..*)?",
                                part, re.I)):
            raise ValueError("Unsafe Windows path component")
    return path


def verify_name(handle, path):
    buf = ct.create_unicode_buffer(32768)
    length = full_name(handle, buf, len(buf), 0)
    check(length)
    if length >= len(buf) or buf.value != "\\\\?\\" + str(path):
        raise ValueError(f"Expected the exact canonical path: {path}")


def info(handle, kind, size):
    data = ct.create_string_buffer(size)
    check(get_info(handle, kind, data, size))
    return data.raw


@contextmanager
def directory(path, *, exclusive=False, junction=False):
    # Keep ancestors open without delete sharing until all renames finish.
    # Windows ignores share denials for metadata-only handles.
    handle = open_file(str(path), ATTRIBUTES | (DELETE if exclusive else LIST_DIRECTORY),
                       0 if exclusive else 3, None, 3, OPEN_REPARSE_DIRECTORY, None)
    check(handle != wt.HANDLE(-1).value)
    try:
        attributes, tag = struct.unpack("<II", info(handle, 9, 8))  # FileAttributeTagInfo
        if not attributes & DIRECTORY:
            raise ValueError(f"Not a directory: {path}")
        if junction:
            if not attributes & REPARSE or tag != MOUNT_POINT:
                raise ValueError("Only a verified directory junction can be replaced")
        elif attributes & REPARSE:
            raise ValueError(f"Reparse point rejected: {path}")
        verify_name(handle, path)
        yield handle
    finally:
        close(handle)


def verify_junction(handle, source):
    # Check the mount point's actual substitute name, not its display label.
    buf, size = ct.create_string_buffer(16384), wt.DWORD()
    check(control(handle, GET_REPARSE_POINT, None, 0, buf, len(buf), ct.byref(size), None))
    raw = buf.raw[:size.value]
    if len(raw) < 16:
        raise ValueError("Incomplete junction metadata")
    tag, length, _, start, count = struct.unpack_from("<IHHHH", raw)
    if (tag != MOUNT_POINT or length + 8 != len(raw) or (start | count) % 2
            or 16 + start + count > len(raw)
            or raw[16 + start:16 + start + count] != ("\\??\\" + str(source)).encode("utf-16-le")):
        raise ValueError("Destination junction must point directly to the exact source")


class RenameInfo(ct.Structure):
    _fields_ = [("flags", wt.DWORD), ("root", wt.HANDLE), ("length", wt.DWORD), ("first", wt.WCHAR)]


def rename(handle, target):
    # FileRenameInfo with ReplaceIfExists = FALSE. Never reopen by name to move or remove.
    encoded = str(target).encode("utf-16-le")
    buf = ct.create_string_buffer(ct.sizeof(RenameInfo) + len(encoded))
    RenameInfo.from_buffer(buf).length = len(encoded)
    ct.memmove(ct.addressof(buf) + RenameInfo.first.offset, encoded, len(encoded))
    check(set_info(handle, 3, buf, len(buf)))


def dispose_junction(handle):
    flag = wt.BOOLEAN(1)
    check(set_info(handle, 4, ct.byref(flag), ct.sizeof(flag)))  # FileDispositionInfo


def apply_move(src, dst, project, link, report):
    # Preserve the actual junction (including ACLs) for rollback, until the new
    # name is verified on the original project handle. Never traverse the link.
    if link is not None:
        parked = dst.with_name(".thoth-junction-" + uuid.uuid4().hex)
        rename(link, parked)
        report["parkedJunction"] = str(parked)
    moved = False
    try:
        rename(project, dst)
        moved = True
        verify_name(project, dst)
        if link is not None:
            dispose_junction(link)
            del report["parkedJunction"]
    except BaseException:
        if moved:
            report["recoveryRequired"] = True
            rename(project, src)
            del report["recoveryRequired"]
        if link is not None:
            rename(link, dst)
            del report["parkedJunction"]
        raise


def perform(args, report):
    if os.name != "nt":
        raise ValueError("Windows required")
    src, dst = ordinary_name(args.source), ordinary_name(args.destination)
    if str(src.parent) != str(dst.parent) or src == dst:
        raise ValueError("Use different sibling folder names in the same parent")
    if args.apply and not args.expected_identity:
        raise ValueError("Apply requires --expected-identity from the approved preflight")
    with ExitStack() as guards:
        for path in reversed(src.parents):
            guards.enter_context(directory(path))
        project = guards.enter_context(directory(src, exclusive=True))
        report["identity"] = "windows:" + info(project, 18, 24).hex()  # FileIdInfo
        if args.expected_identity and args.expected_identity != report["identity"]:
            raise ValueError("Source folder identity changed")
        link = None
        try:
            dst.lstat()
        except FileNotFoundError:
            pass
        else:
            if not args.replace_junction:
                raise ValueError("Destination exists")
            link = guards.enter_context(directory(dst, exclusive=True, junction=True))
            verify_junction(link, src)
            report["junction"] = True
        if args.apply:
            apply_move(src, dst, project, link, report)
    report["status"] = "renamed" if args.apply else "ready"


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--source", required=True)
    parser.add_argument("--destination", required=True)
    parser.add_argument("--expected-identity")
    parser.add_argument("--replace-junction", action="store_true")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    report = dict(status="blocked", source=args.source, destination=args.destination, junction=False)
    try:
        perform(args, report)
    except (ValueError, OSError) as error:
        report["error"] = str(error)
        if getattr(error, "winerror", None):
            report["winerror"] = error.winerror
    print(json.dumps(report))
    return int(report["status"] == "blocked")


if __name__ == "__main__":
    sys.exit(main())
