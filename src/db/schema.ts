export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL,
  servers_json TEXT NOT NULL DEFAULT '{}',
  color TEXT NOT NULL,
  avatar TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(email)
);

CREATE TABLE IF NOT EXISTS mailbox (
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'custom',
  delimiter TEXT NOT NULL DEFAULT '/',
  special_use TEXT,
  subscribed INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (account_id, path)
);

CREATE TABLE IF NOT EXISTS mailbox_state (
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  uid_validity INTEGER NOT NULL DEFAULT 0,
  uid_next INTEGER NOT NULL DEFAULT 0,
  -- Lowest UID the first sync covered: 1 = the whole folder, 0 = not known yet.
  window_start INTEGER NOT NULL DEFAULT 0,
  highest_mod_seq INTEGER NOT NULL DEFAULT 0,
  exists_count INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  PRIMARY KEY (account_id, path)
);

CREATE TABLE IF NOT EXISTS thread (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  participants TEXT NOT NULL DEFAULT '[]',
  last_date TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  has_unread INTEGER NOT NULL DEFAULT 0,
  has_starred INTEGER NOT NULL DEFAULT 0,
  has_attachment INTEGER NOT NULL DEFAULT 0,
  in_inbox INTEGER NOT NULL DEFAULT 0,
  has_sent INTEGER NOT NULL DEFAULT 0,
  has_draft INTEGER NOT NULL DEFAULT 0,
  is_trash INTEGER NOT NULL DEFAULT 0,
  is_spam INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS thread_account_date ON thread(account_id, last_date);
CREATE INDEX IF NOT EXISTS thread_inbox ON thread(account_id, in_inbox, last_date);

CREATE TABLE IF NOT EXISTS message (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  mailbox_path TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'custom',
  uid INTEGER NOT NULL,
  uid_validity INTEGER NOT NULL,
  message_id TEXT,
  in_reply_to TEXT,
  references_json TEXT NOT NULL DEFAULT '[]',
  thread_id INTEGER NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
  subject TEXT NOT NULL DEFAULT '',
  from_name TEXT,
  from_address TEXT,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  reply_to_json TEXT NOT NULL DEFAULT '[]',
  reply_to_checked INTEGER NOT NULL DEFAULT 0,
  date_sent TEXT,
  date_received TEXT NOT NULL,
  sort_date TEXT NOT NULL,
  snippet TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  has_attachment INTEGER NOT NULL DEFAULT 0,
  is_unread INTEGER NOT NULL DEFAULT 0,
  is_starred INTEGER NOT NULL DEFAULT 0,
  is_answered INTEGER NOT NULL DEFAULT 0,
  is_draft INTEGER NOT NULL DEFAULT 0,
  in_inbox INTEGER NOT NULL DEFAULT 0,
  is_sent INTEGER NOT NULL DEFAULT 0,
  is_trash INTEGER NOT NULL DEFAULT 0,
  is_spam INTEGER NOT NULL DEFAULT 0,
  body_state INTEGER NOT NULL DEFAULT 0,
  show_images INTEGER NOT NULL DEFAULT 0,
  -- Flattened BODYSTRUCTURE leaves; lets the body text be fetched without the
  -- attachments and an attachment be downloaded later by its part id.
  structure_json TEXT,
  -- The one-time code this mail carries, as the shared detector read it:
  -- 0 none, 1 low, 2 medium, 3 high. Only medium and up is ever offered.
  otp_code TEXT,
  otp_confidence INTEGER NOT NULL DEFAULT 0,
  -- Where the stored code came from: 'rule' (detectOtp) or 'ai' (the model).
  -- NULL when no code is stored, or for rows stored before this marker.
  otp_source TEXT,
  -- Sender plus subject shape, so dismissing one code silences the next one
  -- from the same sender instead of asking again every time.
  otp_fingerprint TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(account_id, mailbox_path, uid_validity, uid)
);

CREATE INDEX IF NOT EXISTS message_thread ON message(thread_id, sort_date);
CREATE INDEX IF NOT EXISTS message_account_date ON message(account_id, sort_date);
CREATE INDEX IF NOT EXISTS message_message_id ON message(account_id, message_id);
CREATE INDEX IF NOT EXISTS message_mailbox_unread ON message(account_id, mailbox_path, is_unread);
CREATE INDEX IF NOT EXISTS message_inbox_unread ON message(account_id, in_inbox, is_unread);
CREATE INDEX IF NOT EXISTS message_mailbox_sort ON message(account_id, mailbox_path, sort_date);
-- The folder view asks which threads hold a message of this folder. Without
-- this index SQLite looks the folder up and compares thread_id row by row,
-- which grows with the number of messages in the mailbox.
CREATE INDEX IF NOT EXISTS message_mailbox_thread ON message(account_id, mailbox_path, thread_id);

CREATE TABLE IF NOT EXISTS message_body (
  message_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
  html TEXT,
  text TEXT,
  headers TEXT,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachment (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  part_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  content_id TEXT,
  is_inline INTEGER NOT NULL DEFAULT 0,
  local_path TEXT
);

CREATE INDEX IF NOT EXISTS attachment_message ON attachment(message_id);

CREATE TABLE IF NOT EXISTS message_ref (
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  thread_id INTEGER NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
  PRIMARY KEY (account_id, ref)
);

CREATE INDEX IF NOT EXISTS message_ref_thread ON message_ref(thread_id);

CREATE TABLE IF NOT EXISTS draft (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  html TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  in_reply_to TEXT,
  references_json TEXT NOT NULL DEFAULT '[]',
  message_id TEXT,
  server_message_id INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Signatures are global: one list, reused by every account. Each account then
-- picks which signature (or none) to use for new mail and for replies.
CREATE TABLE IF NOT EXISTS signature (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  html TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_signature (
  account_id TEXT PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
  new_signature_id TEXT REFERENCES signature(id) ON DELETE SET NULL,
  reply_signature_id TEXT REFERENCES signature(id) ON DELETE SET NULL
);

-- Translated paragraphs survive restarts. The key is a digest of
-- target + format + source, so the same signature or quoted reply is only
-- sent to the translation service once.
CREATE TABLE IF NOT EXISTS translation_cache (
  key TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  format TEXT NOT NULL,
  translated TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS message_search USING fts5(
  message_id UNINDEXED,
  subject,
  sender,
  recipients,
  snippet,
  body,
  tokenize = 'trigram'
);

-- Filing rules: the sidecar files the mail of an account on its own, by
-- sender, domain, subject, body, recipient, attachment or age. The target is
-- a folder on the server, so a rule always has a real place to put mail in.
CREATE TABLE IF NOT EXISTS rule (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  target_path TEXT NOT NULL DEFAULT '',
  -- 1 keeps the mail in the inbox and files a copy, 0 moves it.
  keep_in_inbox INTEGER NOT NULL DEFAULT 1,
  conditions_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS rule_account ON rule(account_id, sort_order);
`;

export const LATEST_VERSION = 1;
