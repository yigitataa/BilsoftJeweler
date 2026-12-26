"""Run one case against an isolated, socket-only PostgreSQL cluster."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tests/integration'))
from postgres_pricing import Cluster, MIGRATION_ROLE, Blocked


def run(case, clients, seconds):
    base = ROOT / 'artifacts/signalr'
    base.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="sr-", dir=base) as folder:
        db = Cluster(folder)
        db.initialize()
        db.start()
        try:
            db.create_database()
            db.migrate()
            db.seed_branches()
            db.file("tests/integration/branch_memberships.sql", MIGRATION_ROLE)
            env = {k: os.environ[k] for k in ('PATH','HOME','TMPDIR','PLAYWRIGHT_CHANNEL','PRICE_BENCH_WEB') if k in os.environ}
            env.update(PRICE_BENCH_DIRECTORY=folder, NEXT_TELEMETRY_DISABLED='1')
            result = subprocess.run(['node','tests/signalr/client.mjs',case,str(clients),str(seconds)],
                                    cwd=ROOT, env=env, timeout=125)
            return result.returncode
        finally:
            db.control('stop')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('case', choices=['rest','hybrid','reconnect','isolation','changes','browser'])
    parser.add_argument('clients', type=int, choices=[1,10,100,500], default=1, nargs='?')
    parser.add_argument('seconds', type=int, choices=[20,45], default=20, nargs='?')
    args = parser.parse_args()
    try:
        sys.exit(run(args.case, args.clients, args.seconds))
    except Blocked as error:
        print(str(error))
        sys.exit(2)
