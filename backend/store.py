import os
import secrets
import sqlite3
from contextlib import closing
from pathlib import Path


DATA_DIR = Path(os.environ.get("STORAGE_DIR", "/data"))
MEDIA_DIR = DATA_DIR / "media"

SCHEMA = (
    """CREATE TABLE owner (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        name TEXT,
        bio TEXT NOT NULL DEFAULT '',
        avatar TEXT
    )""",
    """CREATE TABLE projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        tagline TEXT NOT NULL,
        body TEXT NOT NULL,
        image TEXT
    )""",
    """CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        expires_at INTEGER NOT NULL
    )""",
)


def connect():
    db = sqlite3.connect(DATA_DIR / "portfolio.sqlite3", timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def initialize():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    MEDIA_DIR.mkdir(exist_ok=True)
    with closing(connect()) as db, db:
        db.execute("PRAGMA journal_mode = WAL")
        db.execute("BEGIN IMMEDIATE")
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if version not in (0, 1, 2, 3, 4):
            raise RuntimeError(f"Unsupported portfolio database version: {version}")

        if version == 0:
            legacy = db.execute(
                "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'students'"
            ).fetchone()
            if legacy:
                migrate_single_owner(db)
            else:
                for statement in SCHEMA:
                    db.execute(statement)
        if version < 2:
            db.execute("CREATE TABLE setup (id INTEGER PRIMARY KEY CHECK (id = 1), nonce TEXT NOT NULL)")
        if version < 3:
            db.execute("ALTER TABLE projects ADD COLUMN title_en TEXT NOT NULL DEFAULT ''")
            db.execute("ALTER TABLE projects ADD COLUMN tagline_en TEXT NOT NULL DEFAULT ''")
            db.execute("ALTER TABLE projects ADD COLUMN body_en TEXT NOT NULL DEFAULT ''")
        if version < 4:
            db.execute("ALTER TABLE owner ADD COLUMN contacts TEXT NOT NULL DEFAULT '{}'")
            db.execute("PRAGMA user_version = 4")

        if db.execute("SELECT 1 FROM owner WHERE id = 1").fetchone():
            return None
        db.execute(
            "INSERT INTO setup (id, nonce) VALUES (1, ?) ON CONFLICT(id) DO NOTHING",
            (secrets.token_hex(32),),
        )
        return db.execute("SELECT nonce FROM setup WHERE id = 1").fetchone()["nonce"]


def migrate_single_owner(db):
    if db.execute("SELECT COUNT(*) FROM students").fetchone()[0] > 1:
        raise RuntimeError("The previous database has multiple accounts. Keep it as a backup and use a separate data directory for each portfolio.")

    sequence = db.execute("SELECT seq FROM sqlite_sequence WHERE name = 'projects'").fetchone()
    db.execute("ALTER TABLE projects RENAME TO legacy_projects")
    db.execute("ALTER TABLE sessions RENAME TO legacy_sessions")
    for statement in SCHEMA:
        db.execute(statement)
    db.execute(
        "INSERT INTO owner (id, email, password_hash, name, bio, avatar) "
        "SELECT 1, email, password_hash, name, bio, avatar FROM students"
    )
    db.execute(
        "INSERT INTO projects (id, title, tagline, body, image) "
        "SELECT id, title, tagline, body, image FROM legacy_projects"
    )
    db.execute("INSERT INTO sessions (id, expires_at) SELECT id, expires_at FROM legacy_sessions")
    if sequence is not None:
        # Keep the next project ID above any IDs that were published and later deleted.
        db.execute("DELETE FROM sqlite_sequence WHERE name = 'projects'")
        db.execute("INSERT INTO sqlite_sequence (name, seq) VALUES ('projects', ?)", (sequence[0],))
    db.execute("DROP TABLE legacy_sessions")
    db.execute("DROP TABLE legacy_projects")
    db.execute("DROP TABLE students")
