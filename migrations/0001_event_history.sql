CREATE TABLE IF NOT EXISTS catalog_events (
 id TEXT PRIMARY KEY,
 source TEXT NOT NULL CHECK(source IN ('launches','events')),
 event_date TEXT,
 precise INTEGER NOT NULL,
 completed INTEGER NOT NULL,
 title TEXT NOT NULL,
 category TEXT NOT NULL,
 search_text TEXT NOT NULL,
 metadata TEXT NOT NULL CHECK(json_valid(metadata)),
 meaningful TEXT NOT NULL,
 first_seen TEXT NOT NULL,
 last_seen TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS catalog_events_date ON catalog_events(event_date,id);
CREATE INDEX IF NOT EXISTS catalog_events_lifecycle ON catalog_events(completed,precise,event_date,id);
CREATE TABLE IF NOT EXISTS catalog_broadcasts (
 event_id TEXT NOT NULL REFERENCES catalog_events(id),
 url TEXT NOT NULL,
 publisher TEXT NOT NULL,
 language TEXT NOT NULL,
 language_name TEXT NOT NULL,
 coverage TEXT NOT NULL,
 metadata TEXT NOT NULL CHECK(json_valid(metadata)),
 listed INTEGER NOT NULL DEFAULT 1,
 first_seen TEXT NOT NULL,
 last_seen TEXT NOT NULL,
 PRIMARY KEY(event_id,url)
);
CREATE INDEX IF NOT EXISTS catalog_broadcasts_filters ON catalog_broadcasts(language,publisher,event_id);
CREATE TABLE IF NOT EXISTS catalog_changes (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,
 event_id TEXT NOT NULL,
 observed_at TEXT NOT NULL,
 metadata TEXT NOT NULL CHECK(json_valid(metadata))
);
CREATE INDEX IF NOT EXISTS catalog_changes_event ON catalog_changes(event_id,sequence DESC);
CREATE TABLE IF NOT EXISTS catalog_control (
 name TEXT PRIMARY KEY,
 value TEXT NOT NULL
);
