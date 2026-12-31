-- Upgrade 0.4 in place. One canonical row for each logical Markdown file.
-- Numeric handles, revisions and old pending suggestions remain valid.
BEGIN IMMEDIATE;
ALTER TABLE notes ADD COLUMN path TEXT;
ALTER TABLE notes ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE notes ADD COLUMN trust TEXT NOT NULL DEFAULT 'person';
ALTER TABLE notes ADD COLUMN run TEXT NOT NULL DEFAULT 'manual';
UPDATE notes SET path=(CASE kind WHEN '待办' THEN 'loops/' WHEN '偏好' THEN 'notes/preference-' ELSE 'notes/' END)||'m'||id||'.md',
                 description=substr(body,1,100);
CREATE TRIGGER manual_path AFTER INSERT ON notes WHEN new.path IS NULL BEGIN
  UPDATE notes SET path=(CASE new.kind WHEN '待办' THEN 'loops/' WHEN '偏好' THEN 'notes/preference-' ELSE 'notes/' END)||'m'||new.id||'.md',
                   description=substr(new.body,1,100) WHERE id=new.id;
END;
CREATE TRIGGER stop_followups AFTER UPDATE OF closed ON notes WHEN new.closed=1 BEGIN
  DELETE FROM followups WHERE path=new.path;
END;
CREATE TRIGGER forget_followups AFTER DELETE ON notes BEGIN
  DELETE FROM followups WHERE path=old.path;
END;
CREATE UNIQUE INDEX note_path ON notes(path);
CREATE TABLE forgotten(path TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE dreams(day TEXT PRIMARY KEY,record TEXT NOT NULL);
CREATE TABLE followups(id TEXT PRIMARY KEY, due INTEGER NOT NULL, note TEXT NOT NULL,
    path TEXT, agent TEXT, state TEXT NOT NULL DEFAULT 'pending');
CREATE INDEX pending ON followups(state,due);
CREATE TABLE wake_runs(id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, scheduled_at INTEGER,
    wake_reasons TEXT NOT NULL, outcome TEXT NOT NULL, result TEXT NOT NULL, outcome_text TEXT NOT NULL,
    cost_usd REAL, limit_usd REAL, state TEXT NOT NULL, reason TEXT NOT NULL);
-- 0.4 used an empty stream to store an explicit opt-out.
UPDATE settings SET value=CASE value WHEN '' THEN 'off' ELSE 'on' END WHERE key='night';
UPDATE settings SET value='auto' WHERE key='reminders' AND value='on';
PRAGMA user_version=2;
COMMIT;
