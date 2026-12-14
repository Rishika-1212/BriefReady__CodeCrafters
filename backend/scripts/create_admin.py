"""Create (or promote) the BriefReady admin account for LOCAL / DEMO use.

Usage (from anywhere; reads backend/.env):
    backend/venv/Scripts/python backend/scripts/create_admin.py [--reset-password]

* Credentials come from ADMIN_EMAIL / ADMIN_PASSWORD (env or backend/.env).
  Only when APP_ENV is `development` or `test` does it fall back to the demo pair
  admin@gmail.com / admin123. Any other APP_ENV requires both variables explicitly.
* The account is created through the Supabase Auth admin API (Supabase stores only a
  bcrypt hash), email pre-confirmed, then `public.profiles.role` is set to 'admin' with the
  service-role DB connection. Sign-up metadata can never grant admin (see handle_new_user).
* Idempotent: an existing user keeps its password unless --reset-password is passed.
* Uses SUPABASE_SECRET_KEY server-side only. Never ship that key to the frontend.
"""
from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path
from uuid import UUID

BACKEND_DIR = Path(__file__).resolve().parents[1]
os.chdir(BACKEND_DIR)  # so `.env` resolves like the API server
sys.path.insert(0, str(BACKEND_DIR))

from pydantic_settings import BaseSettings, SettingsConfigDict  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.core.db import db, get_supabase_admin  # noqa: E402

DEV_ENVS = {"development", "test"}
DEMO_EMAIL = "admin@gmail.com"
DEMO_PASSWORD = "admin123"  # local/demo only; never used outside DEV_ENVS


class AdminSeedSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore", case_sensitive=False)
    app_env: str = "development"
    admin_email: str | None = None
    admin_password: str | None = None


def resolve_credentials(cfg: AdminSeedSettings) -> tuple[str, str]:
    email, password = (cfg.admin_email or "").strip(), cfg.admin_password or ""
    if cfg.app_env in DEV_ENVS:
        return (email or DEMO_EMAIL).lower(), password or DEMO_PASSWORD
    if not email or not password:
        raise SystemExit(
            f"APP_ENV={cfg.app_env}: set ADMIN_EMAIL and ADMIN_PASSWORD explicitly (demo defaults are dev-only)."
        )
    return email.lower(), password


async def main(reset_password: bool) -> None:
    cfg = AdminSeedSettings()
    email, password = resolve_credentials(cfg)
    if len(password) < 6:
        raise SystemExit("ADMIN_PASSWORD must be at least 6 characters.")

    sb = get_supabase_admin()
    await db.connect(get_settings().database_url)
    try:
        user_id = await db.fetchval("select id from auth.users where lower(email) = $1", email)
        if user_id is None:
            res = await asyncio.to_thread(
                sb.auth.admin.create_user,
                {"email": email, "password": password, "email_confirm": True,
                 "user_metadata": {"display_name": "Platform Admin"}},
            )
            user_id = UUID(str(res.user.id))
            print(f"Created auth user {email} ({user_id}).")
        else:
            print(f"Auth user {email} already exists ({user_id}).")
            if reset_password:
                await asyncio.to_thread(
                    sb.auth.admin.update_user_by_id, str(user_id), {"password": password, "email_confirm": True}
                )
                print("Password reset.")

        await db.execute(
            """insert into public.profiles (id, role, full_name, is_guest)
               values ($1, 'admin', 'Platform Admin', false)
               on conflict (id) do update set role = 'admin', is_guest = false""",
            user_id,
        )
        role = await db.fetchval("select role from public.profiles where id = $1", user_id)
        print(f"profiles.role = {role!r}. Admin setup complete.")
    finally:
        await db.disconnect()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Create or promote the BriefReady admin account (local/demo).")
    parser.add_argument("--reset-password", action="store_true", help="Also reset the password of an existing user.")
    asyncio.run(main(parser.parse_args().reset_password))
