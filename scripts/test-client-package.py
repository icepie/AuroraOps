#!/usr/bin/env python3
"""Validate package structure without installing or starting a service."""
import io
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().with_name("package-client.py")
ARCH = {"x86_64": "amd64", "aarch64": "arm64"}.get(platform.machine())


def ar_members(path):
    raw = path.read_bytes()
    if raw[:8] != b"!<arch>\n":
        raise ValueError("invalid ar magic")
    result, pos = {}, 8
    while pos < len(raw):
        header = raw[pos:pos+60]
        if header[58:60] != b"`\n":
            raise ValueError("invalid ar header")
        length = int(header[48:58])
        pos += 60
        result[header[:16].decode().strip().rstrip("/")] = raw[pos:pos+length]
        pos += length + length % 2
    return result


@unittest.skipUnless(ARCH and shutil.which("readelf"), "supported host ELF and readelf required")
class PackagingTest(unittest.TestCase):
    def test_debian_rejects_root_account_without_service_action(self):
        postinst = SCRIPT.parent.parent / "packaging/client/deb/postinst"
        with tempfile.TemporaryDirectory() as mock_bin:
            # Use only controlled mock commands; never call the host managers.
            mocked = {
                "getent": "#!/bin/sh\nexit 0\n",
                "id": "#!/bin/sh\nprintf '0\\n'\n",
                "systemctl": "#!/bin/sh\necho manager-invoked >&2\nexit 99\n",
                "deb-systemd-helper": "#!/bin/sh\necho manager-invoked >&2\nexit 99\n",
                "deb-systemd-invoke": "#!/bin/sh\necho manager-invoked >&2\nexit 99\n",
            }
            for name, contents in mocked.items():
                executable = Path(mock_bin) / name
                executable.write_text(contents)
                executable.chmod(0o755)
            result = subprocess.run(
                ["/bin/sh", postinst, "configure"], env={"PATH": mock_bin}, capture_output=True
            )
            self.assertEqual(result.returncode, 1)
            self.assertIn(b"unprivileged service user", result.stderr)
            self.assertNotIn(b"manager-invoked", result.stderr)

    def test_deb_payload_and_metadata(self):
        fixture = Path(shutil.which("true"))
        with tempfile.TemporaryDirectory() as out:
            args = [SCRIPT, "--format", "deb", "--edition", "stable", "--arch", ARCH,
                    "--version", "0.1.0", "--binary", fixture, "--out", out]
            subprocess.run(args, check=True, capture_output=True)
            members = ar_members(next(Path(out).glob("*.deb")))
            self.assertEqual(list(members), ["debian-binary", "control.tar.gz", "data.tar.gz"])
            self.assertEqual(members["debian-binary"], b"2.0\n")
            with tarfile.open(fileobj=io.BytesIO(members["control.tar.gz"])) as control:
                metadata = control.extractfile("control").read()
                self.assertIn(f"Architecture: {ARCH}\n".encode(), metadata)
                self.assertIn(b"Conflicts: auroraops-client-performance\n", metadata)
                for name in ("postinst", "prerm", "postrm"):
                    self.assertEqual(control.getmember(name).mode, 0o755)
                    script = control.extractfile(name).read()
                    subprocess.run(["sh", "-n"], input=script, check=True)
                    if name == "postinst":
                        self.assertIn(b"adduser --quiet --system", script)
                        self.assertIn(b'id -u auroraops)" -eq 0', script)
                        self.assertNotIn(b"://", script)
                        self.assertNotIn(b"auroraops-inventory.", script)
            with tarfile.open(fileobj=io.BytesIO(members["data.tar.gz"])) as data:
                binary = "usr/libexec/auroraops/client"
                self.assertEqual(data.getmember(binary).mode, 0o755)
                self.assertEqual(data.extractfile(binary).read(), fixture.read_bytes())
                unit = data.extractfile("usr/lib/systemd/system/auroraops-client.service").read()
                desktop = data.extractfile("usr/share/applications/auroraops-client.desktop").read()
                launch = data.extractfile("usr/libexec/auroraops/service").read()
                self.assertIn(b"User=auroraops\nGroup=auroraops\n", unit)
                self.assertIn(b"CapabilityBoundingSet=\n", unit)
                self.assertIn(b"NoNewPrivileges=yes\n", unit)
                self.assertIn(b"RuntimeDirectoryMode=0750\n", unit)
                self.assertIn(b"StateDirectoryMode=0700\n", unit)
                self.assertNotIn(b"User=root", unit)
                self.assertNotIn(b"://", launch)
                self.assertNotIn(b"--enroll", launch)
                self.assertIn(b"ExecStart=/usr/libexec/auroraops/service", unit)
                self.assertIn(b"--ipc-addr /run/auroraops/service.sock", desktop)
                self.assertNotIn(b"service --", desktop)
                privileged = "usr/lib/systemd/system/auroraops-inventory.service"
                timer = "usr/lib/systemd/system/auroraops-inventory.timer"
                root_unit = data.extractfile(privileged).read()
                self.assertIn(b"User=root\nGroup=auroraops", root_unit)
                self.assertIn(b"StateDirectoryMode=0750", root_unit)
                self.assertIn(b"ExecStart=/usr/libexec/auroraops/client system-memory-inventory\n", root_unit)
                self.assertIn(b"ProtectSystem=strict", root_unit)
                self.assertIn(b"PrivateNetwork=yes", root_unit)
                self.assertIn(b"SystemCallFilter=~socket socketpair connect bind listen accept accept4", root_unit)
                self.assertNotIn(b"EnvironmentFile", root_unit)
                self.assertEqual(data.getmember(privileged).mode, 0o644)
                self.assertIn(b"Unit=auroraops-inventory.service", data.extractfile(timer).read())
            wrong = "arm64" if ARCH == "amd64" else "amd64"
            result = subprocess.run(args + ["--arch", wrong], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"does not match", result.stderr)
            if b"GLIBC_" in subprocess.check_output(["readelf", "--version-info", fixture]):
                result = subprocess.run(args + ["--require-glibc-max", "1.0"], capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b"above 1.0", result.stderr)


if __name__ == "__main__":
    unittest.main()
