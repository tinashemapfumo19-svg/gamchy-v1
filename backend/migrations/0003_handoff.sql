-- 0003: single-use hand-off codes for moving a signed-in user between the agent app and the dashboard.
-- One sign-in page serves every role; when a user's home is the other app, the app they signed in to asks
-- for a hand-off code and opens the other app with it. The code is short-lived, single-use and stored only
-- as a SHA-256 hash; redeeming it creates a new session of its own. The bearer token never travels in a URL.

CREATE TABLE auth_handoffs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_session_id UUID NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  code_hash         TEXT NOT NULL UNIQUE,
  target            TEXT NOT NULL CHECK (target IN ('agent', 'dashboard')),
  expires_at        TIMESTAMPTZ NOT NULL,
  used_at           TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX auth_handoffs_user_idx ON auth_handoffs(user_id);
