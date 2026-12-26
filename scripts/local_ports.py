"""Release the standard local Bilsoft listener ports after checking process ownership."""

import argparse
import os
import re
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB_PORT = 3000
API_PORT = 5080


class PortConflict(RuntimeError):
    pass


def inspect(*args):
    return subprocess.run(args, text=True, capture_output=True, timeout=5, check=False)


def listeners(port):
    result = inspect("lsof", "-nP", "-t", f"-iTCP:{port}", "-sTCP:LISTEN")
    if result.returncode not in (0, 1) or result.stderr:
        raise PortConflict(f"{port} portu lsof ile doğrulanamadı.")
    return {int(pid) for pid in result.stdout.split()}


def process_identity(pid):
    directory = inspect("lsof", "-an", "-p", str(pid), "-d", "cwd", "-Fn")
    paths = [Path(line[1:]).resolve() for line in directory.stdout.splitlines() if line.startswith("n")]
    command = inspect("ps", "-p", str(pid), "-o", "command=")
    started = inspect("ps", "-p", str(pid), "-o", "lstart=")
    if not paths or command.returncode or started.returncode or not started.stdout.strip():
        return None

    return paths[0], command.stdout.strip(), started.stdout.strip()


def owned_process(pid, port):
    identity = process_identity(pid)
    if identity is None:
        return None
    cwd, argv, _ = identity
    if port == API_PORT and cwd.is_relative_to(ROOT):
        full_binary = re.escape(str(ROOT / "src/api/bin")) + r"/\S*/Bilsoft\.Kuyumculuk\.Api(?:\.dll)?(?:\s|$)"
        full_fixture = re.escape(str(ROOT / "tests/bin")) + r"/\S*/Bilsoft\.Kuyumculuk\.PriceTests\.dll\s+panel-auth-host(?:\s|$)"
        relative_api = r"^(?:\S*/)?dotnet\s+(?:(?:\./)?src/api/bin/\S*/Bilsoft\.Kuyumculuk\.Api\.dll(?:\s|$)|" \
            r"run\s+.*--project\s+(?:\./)?src/api/Bilsoft\.Kuyumculuk\.Api\.csproj(?:\s|$))"
        if (re.match(rf"^(?:(?:\S*/)?dotnet\s+)?{full_binary}", argv) or
                re.match(rf"^(?:\S*/)?dotnet\s+{full_fixture}", argv) or
                (cwd == ROOT and re.match(relative_api, argv))):
            return identity
    if port == WEB_PORT and cwd == ROOT / "src/web":
        if argv.startswith("next-server (v") or re.match(r"^(?:\S*/)?node\s+\S*next/dist/bin/next\s+(?:start|dev)(?:\s|$)", argv):
            return identity
    return None


def manual_supervisor(pid):
    parent_pid = inspect("ps", "-p", str(pid), "-o", "ppid=").stdout.strip()
    if not parent_pid.isdigit():
        return None
    parent_pid = int(parent_pid)
    identity = process_identity(parent_pid)
    if identity is None:
        return None
    cwd, argv, _ = identity
    launcher = re.escape(str(ROOT / "baslat"))
    if cwd == ROOT and re.fullmatch(
        rf"(?:\S*/)?[Pp]ython[0-9.]*\s+(?:-B\s+)?(?:{launcher}|\./baslat)", argv
    ):
        return parent_pid, identity
    fixture = re.escape(str(ROOT / "tests/e2e/panel_fixture.py"))
    fixture_mode = r"(?:--manual(?:\s+--(?:market|roles|store-day|payments|documents|pilot))*|--retail-demo|--demo-login)"
    if cwd == ROOT and re.fullmatch(rf"(?:\S*/)?[Pp]ython\S*\s+(?:-B\s+)?(?:{fixture}|(?:\./)?tests/e2e/panel_fixture\.py)\s+{fixture_mode}", argv):
        return parent_pid, identity
    return None


def ensure_bind(port):
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError as error:
            raise PortConflict(f"127.0.0.1:{port} dinleme için kullanılamıyor ({error.strerror}).") from error


def prepare_ports(ports):
    owned = {}
    for port in ports:
        pids = listeners(port)
        if not pids:
            ensure_bind(port)
        for pid in pids:
            fingerprint = owned_process(pid, port)
            if fingerprint is None:
                raise PortConflict(f"{port} portunu PID {pid} tutuyor. Bilsoft sahipliği doğrulanamadı.")
            owned[port, pid] = fingerprint, manual_supervisor(pid)

    stopped = set()
    for (port, pid), (fingerprint, supervisor) in owned.items():
        if pid not in listeners(port):
            continue
        if supervisor and supervisor[0] in stopped:
            continue
        if owned_process(pid, port) != fingerprint:
            raise PortConflict(f"{port} portundaki PID {pid} değişti.")
        if supervisor and manual_supervisor(pid) != supervisor:
            raise PortConflict(f"{port} portundaki Bilsoft başlatıcısı değişti.")
        target = supervisor[0] if supervisor else pid
        try:
            os.kill(target, signal.SIGINT if supervisor else signal.SIGTERM)
        except ProcessLookupError:
            continue
        stopped.add(target)
        print(f"{port}: önceki Bilsoft {'başlatıcısı' if supervisor else 'süreci'} kapatılıyor (PID {target}).", flush=True)

    deadline = time.monotonic() + 12
    for port in ports:
        while listeners(port) and time.monotonic() < deadline:
            time.sleep(0.15)
        remaining = listeners(port)
        if remaining:
            raise PortConflict(f"{port} portu kapanış sonrası hâlâ kullanımda (PID {', '.join(map(str, sorted(remaining)))}).")
        ensure_bind(port)
        print(f"127.0.0.1:{port} boş ve kullanıma hazır.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ports", type=int, nargs="+", choices=(WEB_PORT, API_PORT))
    args = parser.parse_args()
    try:
        prepare_ports(tuple(dict.fromkeys(args.ports)))
    except (PortConflict, OSError, subprocess.SubprocessError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
