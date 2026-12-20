#!/usr/bin/env python3
"""Build AuroraOps Linux QA packages from a prebuilt GUI-enabled ELF, without installing."""
import argparse
import gzip
import io
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile

NAME = "auroraops-client"
SERVICE = NAME + ".service"
BASE = Path(__file__).resolve().parent.parent / "packaging" / "client"


def tar_gz(files, timestamp):
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, mode="wb", mtime=timestamp) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as tf:
            directories = {str(parent) for name, _, _ in files
                           for parent in Path(name).parents if parent != Path(".")}
            for directory in sorted(directories):
                entry = tarfile.TarInfo(directory)
                entry.type = tarfile.DIRTYPE
                entry.mode, entry.mtime = 0o755, timestamp
                entry.uname = entry.gname = "root"
                tf.addfile(entry)
            for name, content, mode in sorted(files):
                entry = tarfile.TarInfo(name)
                entry.size, entry.mode, entry.mtime = len(content), mode, timestamp
                entry.uname = entry.gname = "root"
                tf.addfile(entry, io.BytesIO(content))
    return output.getvalue()


def deb(out, control, data, timestamp):
    with out.open("xb") as f:
        f.write(b"!<arch>\n")
        for name, content in [
            ("debian-binary", b"2.0\n"),
            ("control.tar.gz", tar_gz(control, timestamp)),
            ("data.tar.gz", tar_gz(data, timestamp)),
        ]:
            header = f"{name+'/':<16}{timestamp:<12}{0:<6}{0:<6}{0o100644:<8o}{len(content):<10}`\n"
            f.write(header.encode("ascii"))
            f.write(content)
            if len(content) % 2:
                f.write(b"\n")


def host_facts(binary, arch):
    data = binary.read_bytes()
    expected = {"amd64": 62, "arm64": 183}[arch]
    if (len(data) < 64 or data[:6] != b"\x7fELF\x02\x01" or
            struct.unpack_from("<H", data, 18)[0] != expected or
            struct.unpack_from("<H", data, 16)[0] not in (2, 3) or
            struct.unpack_from("<Q", data, 24)[0] == 0):
        raise ValueError("client payload does not match the requested executable ELF architecture")
    elf = subprocess.check_output(["readelf", "--version-info", str(binary)], text=True)
    versions = set(re.findall(r"\bGLIBC_([0-9]+(?:\.[0-9]+)+)\b", elf))
    return data, max(versions, key=lambda x: tuple(map(int, x.split("."))), default=None)


def render(template, **values):
    text = (BASE / template).read_text()
    for k, v in values.items():
        text = text.replace("@" + k.upper() + "@", v)
    return text.encode()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--format", choices=["deb", "rpm"], required=True)
    p.add_argument("--edition", choices=["stable", "performance"], required=True)
    p.add_argument("--arch", choices=["amd64", "arm64"], required=True)
    p.add_argument("--version", required=True, help="numeric MAJOR.MINOR.PATCH")
    p.add_argument("--binary", type=Path, required=True, help="prebuilt GUI-enabled client")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--require-glibc-max", help="reject dynamic glibc requirements above this version")
    args = p.parse_args()
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", args.version):
        p.error("expected numeric version MAJOR.MINOR.PATCH")
    try:
        binary, version = host_facts(args.binary.resolve(), args.arch)
    except (ValueError, OSError, subprocess.CalledProcessError) as e:
        p.error(str(e))
    if args.require_glibc_max:
        if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)+", args.require_glibc_max):
            p.error("invalid glibc ceiling")
        parts = lambda v: tuple(int(x) for x in v.split("."))
        if version and parts(version) > parts(args.require_glibc_max):
            p.error(f"ELF requires GLIBC_{version}, above {args.require_glibc_max}")
    print(f"Maximum dynamic glibc symbol: {version or 'none in ELF version table'}")
    args.out.mkdir(parents=True, exist_ok=True)
    package = f"{NAME}-{args.edition}"
    other = f"{NAME}-{'performance' if args.edition == 'stable' else 'stable'}"
    files = [
        ("usr/libexec/auroraops/client", binary, 0o755),
        ("usr/libexec/auroraops/service", render("service-start.sh", edition=args.edition), 0o755),
        ("usr/lib/systemd/system/" + SERVICE, (BASE / SERVICE).read_bytes(), 0o644),
        ("usr/share/applications/auroraops-client.desktop", (BASE / "auroraops-client.desktop").read_bytes(), 0o644),
        ("usr/share/icons/hicolor/scalable/apps/auroraops-client.svg", (BASE.parent.parent / "web/public/assets/auroraops-mark.svg").read_bytes(), 0o644),
    ]
    inventory_units = ("auroraops-inventory.service", "auroraops-inventory.timer")
    if args.edition == "stable":
        files.extend((f"usr/lib/systemd/system/{unit}", (BASE / unit).read_bytes(), 0o644)
                     for unit in inventory_units)
    if args.format == "deb":
        control = (
            f"Package: {package}\nVersion: {args.version}\nArchitecture: {args.arch}\n"
            f"Maintainer: AuroraOps Project\nConflicts: {other}\n"
            "Section: admin\nPriority: optional\nDepends: adduser, init-system-helpers, systemd (>= 235)"
            + (f", libc6 (>= {version})" if version else ", libc6") +
            "\nDescription: AuroraOps endpoint client (QA build)\n"
        )
        timestamp = int(os.environ.get("SOURCE_DATE_EPOCH", "0"))
        if not 0 <= timestamp <= 0xFFFFFFFF:
            p.error("SOURCE_DATE_EPOCH out of range")
        scripts = [(n, (BASE / "deb" / n).read_bytes(), 0o755) for n in ["postinst", "prerm", "postrm"]]
        path = args.out / f"{package}_{args.version}_{args.arch}.deb"
        deb(path, scripts + [("control", control.encode(), 0o644)], files, timestamp)
        print(path)
    else:
        if not shutil.which("rpmbuild"):
            p.error("rpmbuild is required")
        arch = {"amd64": "x86_64", "arm64": "aarch64"}[args.arch]
        with tempfile.TemporaryDirectory(prefix="aurora-rpm-") as tmp:
            base = Path(tmp)
            for name, content, mode in files:
                path = base / "SOURCES/payload" / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(content)
                path.chmod(mode)
            spec = base / "client.spec"
            spec.write_bytes(render("client.spec", name=package, other=other, version=args.version,
                                    inventory_files="\n".join(f"/usr/lib/systemd/system/{unit}" for unit in inventory_units)
                                    if args.edition == "stable" else "",
                                    inventory_remove="systemctl disable --now auroraops-inventory.timer || exit $?\n    systemctl stop auroraops-inventory.service || exit $?"
                                    if args.edition == "stable" else ":"))
            subprocess.run(["rpmbuild", "-bb", "--target", arch, "--define", f"_topdir {base}", str(spec)], check=True)
            paths = list((base / "RPMS" / arch).glob(f"{package}-{args.version}-1.*.rpm"))
            if len(paths) != 1:
                raise RuntimeError("unexpected RPM builder output")
            path = args.out / paths[0].name
            with path.open("xb") as dst, paths[0].open("rb") as src:
                shutil.copyfileobj(src, dst)
            print(path)


if __name__ == "__main__":
    main()
