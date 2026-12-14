import os

# Must be set before any `app.*` import reads settings.
os.environ.update({
    "APP_ENV": "test",
    "SUPABASE_URL": "http://localhost:54321",
    "SUPABASE_SECRET_KEY": "sb_secret_test",
    "SUPABASE_JWT_SECRET": "test-jwt-secret-test-jwt-secret-1234567890",
    "DATABASE_URL": os.environ.get("TEST_DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:5432/briefready_test"),
    "AI_ENGINE_MODE": "http",   # no network is touched unless a test installs a fake client
    # Rate limiting / duplicate detection are exercised explicitly in test_rate_limit.py; keep other suites unaffected.
    "RATE_LIMIT_ENABLED": "false",
    "RATE_LIMIT_BACKEND": "memory",
    "IDEMPOTENCY_DUPLICATE_WINDOW_S": "0",
})
