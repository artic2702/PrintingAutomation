import { DatabaseSync } from "node:sqlite";

// Money is kept in paise, times in milliseconds.
const schema = `
CREATE TABLE IF NOT EXISTS shops (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  bw_price INTEGER NOT NULL DEFAULT 200 CHECK (bw_price >= 0),
  colour_price INTEGER NOT NULL DEFAULT 1000 CHECK (colour_price >= 0),
  trusted_limit INTEGER NOT NULL DEFAULT 10000 CHECK (trusted_limit >= 0),
  bw_printer TEXT NOT NULL DEFAULT '',
  bw_two_sided INTEGER NOT NULL DEFAULT 0,
  colour_printer TEXT NOT NULL DEFAULT '',
  colour_two_sided INTEGER NOT NULL DEFAULT 0,
  qr_type TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL,
  page_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  file_id TEXT NOT NULL REFERENCES files(id),
  customer TEXT NOT NULL,
  phone TEXT NOT NULL,
  pages TEXT NOT NULL,
  colour_pages TEXT NOT NULL,
  copies INTEGER NOT NULL,
  two_sided INTEGER NOT NULL,
  trusted INTEGER NOT NULL,
  bw_count INTEGER NOT NULL,
  colour_count INTEGER NOT NULL,
  bw_price INTEGER NOT NULL,
  colour_price INTEGER NOT NULL,
  total INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting','printing','hold','ready','completed','cancelled')),
  problem TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  closed_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS orders_by_state ON orders (shop_id, state);

CREATE TABLE IF NOT EXISTS print_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  order_id INTEGER NOT NULL REFERENCES orders(id),
  state TEXT NOT NULL CHECK (state IN ('queued','sent','done','failed','cancelled')),
  created_at INTEGER NOT NULL,
  finished_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS jobs_by_state ON print_jobs (shop_id, state);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  file_id TEXT NOT NULL REFERENCES files(id),
  customer TEXT NOT NULL,
  phone TEXT NOT NULL,
  trusted INTEGER NOT NULL,
  state TEXT NOT NULL
) STRICT;

-- What was said in a chat. body is JSON. A chat can still be in waiting_chats, so there is no reference.
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  sender TEXT NOT NULL CHECK (sender IN ('student','shop')),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS messages_by_chat ON chat_messages (chat_id, id);

-- Papers besides normal A4, which is always there and uses the prices of the shop.
CREATE TABLE IF NOT EXISTS papers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  name TEXT NOT NULL,
  size TEXT NOT NULL,
  bw_price INTEGER NOT NULL CHECK (bw_price >= 0),
  colour_price INTEGER NOT NULL CHECK (colour_price >= 0),
  two_sided INTEGER NOT NULL,
  colour_printer INTEGER NOT NULL, -- 1: always the colour printer
  available INTEGER NOT NULL
) STRICT;

-- The paper that is in each printer now. No row means normal A4. Test mode has its own rows, because nobody loads paper for it.
CREATE TABLE IF NOT EXISTS loaded_papers (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  printer TEXT NOT NULL,
  test_mode INTEGER NOT NULL,
  paper_key TEXT NOT NULL,
  PRIMARY KEY (shop_id, printer, test_mode)
) STRICT;

-- Chats whose file has not come yet, or is still being read.
CREATE TABLE IF NOT EXISTS waiting_chats (
  id TEXT PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  customer TEXT NOT NULL,
  phone TEXT NOT NULL,
  trusted INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
`;

/** Adds a column that older databases do not have yet. */
function addColumn(db: DatabaseSync, table: string, column: string, type: string) {
  const exists = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(schema);
  addColumn(db, "files", "colour_found", "TEXT"); // pages that seem to have colour; null if not checked
  addColumn(db, "orders", "pay_by", "TEXT"); // what the student said: 'upi' or 'counter'
  // The state 'ready' only says that Windows took the pages. This is when the shop checked the paper.
  addColumn(db, "orders", "ready_at", "INTEGER");
  // A copy of the paper, so later changes in Settings never touch an order. Empty is normal A4. Same key: the same paper in the printer.
  for (const part of ["paper_name", "paper_size", "paper_key"]) addColumn(db, "orders", part, "TEXT NOT NULL DEFAULT ''");
  addColumn(db, "orders", "paper_colour_printer", "INTEGER NOT NULL DEFAULT 0");
  for (const detail of ["phone", "hours", "address"]) addColumn(db, "shops", detail, "TEXT NOT NULL DEFAULT ''");
  db.exec("INSERT OR IGNORE INTO shops (id, name) VALUES (1, 'My print shop')");
  return db;
}

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
