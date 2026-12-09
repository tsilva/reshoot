"""Fixed metadata-only client inside the native Agent Vault OS sandbox."""

import json
import os
from pathlib import Path
import queue
import pwd
import re
import socket
import subprocess
import sys
import threading
import time

PREFIX = Path(pwd.getpwuid(os.getuid()).pw_dir) / ".config/infisical"
RELEASE = PREFIX / "database-relay/releases/0.1.0-324d8df897ada06e"
sys.path.insert(0, str(RELEASE / "lib/python3.11/site-packages"))
from psycopg import pq  # noqa: E402 -- use only the protected runtime, with site hooks disabled

CLI = PREFIX / "cli/0.45.14/infisical"
DATABASE = "reshoot_agent_vault_dev"
ROLE = "reshoot_native_metadata"
SERVICE = "reshoot-postgres-metadata"
FINGERPRINT = (
    "SHA256:37:B2:E0:81:45:EC:C0:58:46:2E:D1:2F:E1:2B:E6:AE:"
    "2B:78:B1:B3:F0:21:CD:8F:EC:54:CC:30:2D:36:9E:37"
)
SQL = """SELECT json_build_object(
 'db',current_database(),'role',current_user,
 'database_create',has_database_privilege(current_database(),'CREATE'),
 'database_temp',has_database_privilege(current_database(),'TEMP'),
 'schema_create',has_schema_privilege('public','CREATE'),
 'schema_usage',has_schema_privilege('public','USAGE'),
 'elevated',(SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
             FROM pg_roles WHERE rolname=current_user),
 'membership',EXISTS(SELECT 1 FROM pg_auth_members
                    WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)),
 'app_table_access',EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
  AND has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')),
 'read_only',current_setting('transaction_read_only')='on')::text AS check"""


def check_row(connection):
    result = connection.exec_(SQL.encode())
    if result.status != pq.ExecStatus.TUPLES_OK:
        raise ValueError("Metadata query failed")
    row = json.loads(result.get_value(0, 0))
    if (
        set(row)
        != {
            "db",
            "role",
            "read_only",
            "database_create",
            "database_temp",
            "schema_create",
            "schema_usage",
            "elevated",
            "membership",
            "app_table_access",
        }
        or row["db"] != DATABASE
        or row["role"] != ROLE
        or row["read_only"] is not True
        or any(
            row[key] is not False
            for key in row
            if key not in {"db", "role", "read_only"}
        )
    ):
        raise ValueError("Database identity or permission mismatch")


def main(arguments):
    if (
        len(arguments) != 1
        or not arguments[0].isdigit()
        or not 1024 < int(arguments[0]) < 65536
    ):
        raise ValueError("Expected the one selected local port")
    port = int(arguments[0])
    if not os.environ.get("INFISICAL_AGENT_VAULT_SESSION_TOKEN") or any(
        os.environ.get(name)
        for name in (
            "PGPASSWORD",
            "PGPASSFILE",
            "PGSERVICE",
            "PGSERVICEFILE",
            "DATABASE_URL",
            "OPENROUTER_API_KEY",
            "INFISICAL_TOKEN",
        )
    ):
        raise ValueError("Expected a password-free scoped environment")
    process = None
    result = {"ok": False}
    stage = "native-connect"
    try:
        process = subprocess.Popen(
            [
                str(CLI),
                "agent-vault",
                "connect",
                SERVICE,
                "--port",
                str(port),
                "--domain=https://app.infisical.com",
                "--proxy=127.0.0.1:8283",
                "--ca-fingerprint=" + FINGERPRINT,
                "--telemetry=false",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        output = queue.Queue()

        def collect(stream):
            for line in stream:
                output.put(line)

        workers = [
            threading.Thread(target=collect, args=(stream,), daemon=True)
            for stream in (process.stdout, process.stderr)
        ]
        for worker in workers:
            worker.start()
        ready = False
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline:
            try:
                line = output.get(timeout=0.5)
            except queue.Empty:
                if process.poll() is not None:
                    break
                continue
            if re.search(r"127\.0\.0\.1:" + str(port) + r"\b", line):
                ready = True
                break
        if not ready:
            raise ValueError("Native tunnel did not start")
        stage = "metadata-query"
        connection = pq.PGconn.connect(
            f"host=127.0.0.1 port={port} user=agent dbname={DATABASE} "
            "sslmode=disable connect_timeout=10".encode()
        )
        try:
            if connection.status != pq.ConnStatus.OK:
                raise ValueError("Database authentication failed")
            check_row(connection)
        finally:
            connection.finish()
        stage = "database-scope"
        other = pq.PGconn.connect(
            f"host=127.0.0.1 port={port} user=another-placeholder dbname=postgres "
            "sslmode=disable connect_timeout=10".encode()
        )
        try:
            # Native PostgreSQL must either refuse the alternate database or
            # keep the service's fixed database and stored account.
            if other.status == pq.ConnStatus.OK:
                check_row(other)
        finally:
            other.finish()
        stage = "sandbox"
        binding = json.loads((PREFIX / "database-relay/reshoot/relay.json").read_text())
        try:
            socket.create_connection(("127.0.0.1", binding["database_port"]), timeout=2)
        except PermissionError:
            pass
        else:
            raise ValueError("Direct database access must be denied")
        try:
            (PREFIX / "database-relay/reshoot/setup.json").read_bytes()
        except PermissionError:
            pass
        else:
            raise ValueError("Credential/profile access must be denied")
        result = {"ok": True, "read_only": True, "credential_mode": "none"}

    except Exception:
        result = {
            "ok": False,
            "stage": stage,
            "reason": "Native PostgreSQL metadata check failed; details withheld",
        }
    finally:
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
    print(json.dumps(result))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception:
        print(
            '{"ok":false,"reason":"Native PostgreSQL metadata check failed; details withheld"}'
        )
        sys.exit(1)
