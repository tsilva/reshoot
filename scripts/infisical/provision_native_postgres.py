"""Trusted setup of Reshoot's native metadata-only PostgreSQL route; never exports a key."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import stat
import subprocess
import sys
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
PREFIX = Path.home() / ".config/infisical"
RELEASE = PREFIX / "database-relay/releases/0.1.0-324d8df897ada06e"
CLI = PREFIX / "cli/0.45.14/infisical"
DOMAIN = "https://app.infisical.com"
API = "/api/v1/agent-vault/access-bundles"
ENV = {"HOME": str(Path.home()), "PATH": "/opt/homebrew/bin:/usr/bin:/bin"}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def source_digest():
    files={".runbox.yaml","scripts/native-postgres-check.py"}
    values={name:digest(ROOT/name) for name in files}
    return hashlib.sha256(json.dumps(values,sort_keys=True).encode()).hexdigest()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args):
        raise ValueError("Administrative redirect rejected")


def api(token, method, path, body=None):
    request = urllib.request.Request(
        DOMAIN + path,
        method=method,
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
        },
        data=None if body is None else json.dumps(body).encode(),
    )
    try:
        with urllib.request.build_opener(
            urllib.request.ProxyHandler({}), NoRedirect()
        ).open(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError:
        raise ValueError(
            "Infisical administration rejected the request; details withheld"
        ) from None


def provision(expected_source, expected_binding, check_only=False):
    raise ValueError('Runbox metadata publication requires explicit trusted review before provisioning; no credentials read or changes made')
    os.umask(0o077)
    binding_path = PREFIX / "database-relay/reshoot/relay.json"
    if source_digest() != expected_source or digest(binding_path) != expected_binding:
        raise ValueError("Source or target binding differs from trusted review")
    if (
        digest(CLI)
        != "4764210e6037f2d0f1116d99bbae378dd04b9b4a2d284d53f0884b44c42c4153"
    ):
        raise ValueError("Unreviewed Infisical binary")
    spec = importlib.util.spec_from_file_location(
        "reader", ROOT / "scripts/infisical/administration.py"
    )
    reader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reader)
    if reader.PROFILE.exists():
        raise ValueError(
            "An existing native profile must be reviewed, never overwritten"
        )
    binding = json.loads(binding_path.read_text())
    if (
        binding["database"] != reader.DATABASE
        or binding["role"] != "reshoot_agent_vault_app"
        or type(binding["database_port"]) is not int
    ):
        raise ValueError("Unreviewed isolated database")
    base = PREFIX / "database-relay/reshoot"
    socket = base / "socket"
    info = socket.lstat()
    if (
        socket.resolve() != socket
        or not stat.S_ISDIR(info.st_mode)
        or info.st_uid != os.getuid()
        or info.st_mode & 0o077
    ):
        raise ValueError("Expected the protected isolated database socket")
    if (base / "data/pg_hba.conf").read_text() != (
        "local all all trust\nhost all all 127.0.0.1/32 scram-sha-256\n"
    ):
        raise ValueError("The existing local authentication policy requires review")
    status = subprocess.run(
        ["/opt/homebrew/bin/pg_ctl", "-D", str(base / "data"), "status"],
        env=ENV,
        capture_output=True,
    )
    if status.returncode:
        raise ValueError("Existing isolated database is stopped; no server was started")
    login = subprocess.run(
        [
            str(CLI),
            "--domain=" + DOMAIN,
            "--silent",
            "--telemetry=false",
            "user",
            "get",
            "token",
            "--plain",
        ],
        env=ENV,
        capture_output=True,
        text=True,
        timeout=45,
    )
    if login.returncode:
        raise ValueError("Infisical login renewal is required; details withheld")
    token = login.stdout.strip()
    bundles = api(
        token, "GET", API + "?projectId=" + reader.VAULT_PROJECT + "&limit=100"
    )["accessBundles"]
    if any(row["name"] == reader.BUNDLE for row in bundles):
        raise ValueError(
            "An existing native access bundle needs explicit recovery review"
        )
    sys.path.insert(0, str(RELEASE / "lib/python3.11/site-packages"))
    import psycopg
    from psycopg import sql

    password = None
    profile_created = None
    bid = None
    committed = False
    complete = False
    # The administrative socket uses its existing OS-protected local trust.
    # Source passwords and PostgreSQL password verifiers are never retrieved.
    try:
        with psycopg.connect(
            host=str(socket), port=binding["database_port"], dbname="postgres"
        ) as admin:
            if admin.execute(
                "SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=%s)", (reader.ROLE,)
            ).fetchone()[0]:
                raise ValueError("The selected role already exists; refusing rotation")
            expected_logs = {
                "log_statement": "none",
                "log_min_error_statement": "panic",
                "log_min_duration_statement": "-1",
                "log_min_duration_sample": "-1",
                "log_duration": "off",
                "debug_print_parse": "off",
                "debug_print_rewritten": "off",
                "debug_print_plan": "off",
                "shared_preload_libraries": "",
                "session_preload_libraries": "",
                "local_preload_libraries": "",
            }
            for name, value in expected_logs.items():
                if (
                    admin.execute(
                        sql.SQL("SHOW {}").format(sql.Identifier(name))
                    ).fetchone()[0]
                    != value
                ):
                    raise ValueError(
                        "Database logging needs separate review before trusted password setup"
                    )
            if (
                admin.execute("SHOW password_encryption").fetchone()[0]
                != "scram-sha-256"
            ):
                raise ValueError("Expected the existing SCRAM password policy")
            if check_only:
                return {
                    "ok": True,
                    "read_only_preflight": True,
                    "isolated_target_verified": True,
                    "no_existing_role_or_bundle": True,
                    "existing_logging_and_scram_verified": True,
                    "provisioned": False,
                }
            password = secrets.token_urlsafe(48)
            bundle = api(
                token,
                "POST",
                API,
                {"projectId": reader.VAULT_PROJECT, "name": reader.BUNDLE},
            )["accessBundle"]
            bid = bundle["id"]
            service_result = api(
                token,
                "POST",
                API + "/" + bid + "/services",
                {
                    "type": "postgres",
                    "name": reader.SERVICE,
                    "host": "127.0.0.1",
                    "port": binding["database_port"],
                    "database": reader.DATABASE,
                    "tls": {"enabled": False, "verify": True},
                    "credential": {
                        "type": "basic",
                        "username": reader.ROLE,
                        "password": password,
                    },
                },
            )
            service = service_result["service"]
            if any(
                service.get(name) != value
                for name, value in {
                    "type": "postgres",
                    "name": reader.SERVICE,
                    "host": "127.0.0.1",
                    "port": binding["database_port"],
                    "database": reader.DATABASE,
                }.items()
            ):
                raise ValueError(
                    "Native PostgreSQL service metadata differs from review"
                )
            admin.execute(
                sql.SQL(
                    "CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2"
                ).format(sql.Identifier(reader.ROLE), sql.Literal(password))
            )
            admin.execute(
                sql.SQL("ALTER ROLE {} SET default_transaction_read_only=on").format(
                    sql.Identifier(reader.ROLE)
                )
            )
            admin.execute(
                sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                    sql.Identifier(reader.DATABASE), sql.Identifier(reader.ROLE)
                )
            )
        committed = True
        reader.BASE.mkdir(mode=0o700, exist_ok=True)
        parent = reader.BASE.lstat()
        if (
            reader.BASE.resolve() != reader.BASE
            or parent.st_uid != os.getuid()
            or parent.st_mode & 0o077
        ):
            raise ValueError(
                "Native profile directory must be canonical and owner-only"
            )
        profile = {
            "version": 1,
            "repository": "reshoot",
            "repo_path": str(ROOT),
            "source_project_id": reader.SOURCE_PROJECT,
            "source_environment": "dev",
            "source_path": "/agents/database",
            "vault_project_id": reader.VAULT_PROJECT,
            "bundle": reader.BUNDLE,
            "service": reader.SERVICE,
            "database": reader.DATABASE,
            "role": reader.ROLE,
            "upstream_host": "127.0.0.1",
            "upstream_port": binding["database_port"],
            "python_real": str(reader.PYTHON.resolve()),
            "code_sha256": {
                name: digest(ROOT / name) for name in reader.source_files()
            },
            "runtime_sha256": {
                name: digest(path) for name, path in reader.runtime_files().items()
            },
        }
        if (
            source_digest() != expected_source
            or digest(binding_path) != expected_binding
        ):
            raise ValueError("Source changed during trusted setup")
        with reader.PROFILE.open("x") as output:
            json.dump(profile, output, indent=2)
            output.write("\n")
        reader.PROFILE.chmod(0o600)
        profile_created = reader.PROFILE.read_bytes()
        reader.load_profile()
        complete = True
        return {
            "ok": True,
            "native_postgres_provisioned": True,
            "metadata_only_account": True,
            "application_table_grants": False,
            "source_password_retrieved": False,
            "existing_account_and_relay_changed": False,
            "default_changed": False,
            "server_restarted": False,
        }
    finally:
        if not complete:
            if (
                profile_created is not None
                and reader.PROFILE.read_bytes() == profile_created
            ):
                reader.PROFILE.unlink()
            if committed:
                with psycopg.connect(
                    host=str(socket), port=binding["database_port"], dbname="postgres"
                ) as admin:
                    admin.execute(
                        sql.SQL("REVOKE CONNECT ON DATABASE {} FROM {}").format(
                            sql.Identifier(reader.DATABASE), sql.Identifier(reader.ROLE)
                        )
                    )
                    admin.execute(
                        sql.SQL("DROP ROLE {}").format(sql.Identifier(reader.ROLE))
                    )
            if bid:
                api(token, "DELETE", API + "/" + bid)



def runbox_administration():
    location=Path(__file__).resolve()
    root=next(p for p in location.parents if (p/'scripts/infisical/administration.py').is_file())
    spec=importlib.util.spec_from_file_location('reviewed_runbox_administration',root/'scripts/infisical/administration.py')
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def main():
    if '--plan' in sys.argv[1:]:
        if sys.argv[1:] != ['--plan']: raise ValueError('Use --plan without provisioning arguments')
        print(json.dumps(runbox_administration().publication_plan()))
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-sha256", required=True)
    parser.add_argument("--binding-sha256", required=True)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    raise ValueError('Runbox metadata publication requires explicit trusted review before provisioning; no credentials read or changes made')
    return provision(args.source_sha256, args.binding_sha256, args.check)


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception:
        print(
            '{"ok":false,"reason":"Trusted native setup stopped; diagnostics withheld"}'
        )
        sys.exit(1)
