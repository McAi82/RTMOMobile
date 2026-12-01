// rtmo-mobile/src/db/database.ts
import * as SQLite from "expo-sqlite";

const DB_NAME = "rtmo_offline.db";
const SCHEMA_VERSION = 3;

let _db: SQLite.SQLiteDatabase | null = null;
let _initPromise: Promise<SQLite.SQLiteDatabase> | null = null;

async function openDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (_db) return _db;
  _db = await SQLite.openDatabaseAsync(DB_NAME);
  return _db;
}

export async function initDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (_initPromise) return _initPromise;

  _initPromise = (async () => {
    const db = await openDatabase();

    await db.execAsync(`PRAGMA journal_mode = WAL;`);
    await db.execAsync(`PRAGMA foreign_keys = ON;`);

    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS schema_version (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL
      );
    `);

    const row = await db.getFirstAsync<{ version: number }>(
      `SELECT version FROM schema_version WHERE id = 1`,
    );
    const currentVersion = row?.version ?? 0;

    if (currentVersion < SCHEMA_VERSION) {
      await runMigrations(db, currentVersion);
      await db.runAsync(
        `INSERT OR REPLACE INTO schema_version (id, version) VALUES (1, ?)`,
        [SCHEMA_VERSION],
      );
    }

    console.log(`🗄️  SQLite ready (schema v${SCHEMA_VERSION})`);
    return db;
  })();

  return _initPromise;
}

async function runMigrations(
  db: SQLite.SQLiteDatabase,
  fromVersion: number,
): Promise<void> {
  if (fromVersion < 1) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS pending_attendance (
        local_id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        image_path TEXT NOT NULL,
        location TEXT,
        timestamp TEXT NOT NULL,
        enforcer_id INTEGER,
        enforcer_name TEXT,
        face_verified INTEGER DEFAULT 0,
        face_confidence REAL DEFAULT 0,
        sync_status TEXT DEFAULT 'pending',
        sync_attempts INTEGER DEFAULT 0,
        last_sync_error TEXT,
        server_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attendance_status
        ON pending_attendance(sync_status);

      CREATE TABLE IF NOT EXISTS pending_tickets (
        local_id TEXT PRIMARY KEY,
        ticket_number TEXT,
        violator_id INTEGER,
        vehicle_id INTEGER,
        violation_ids TEXT NOT NULL,
        violation_names TEXT,
        location TEXT,
        latitude REAL,
        longitude REAL,
        violation_datetime TEXT,
        remarks TEXT,
        total_fine REAL DEFAULT 0,
        violator_name TEXT,
        plate_number TEXT,
        enforcer_id INTEGER,
        enforcer_name TEXT,
        is_offline INTEGER DEFAULT 1,
        sync_status TEXT DEFAULT 'pending',
        sync_attempts INTEGER DEFAULT 0,
        last_sync_error TEXT,
        server_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tickets_status
        ON pending_tickets(sync_status);

      CREATE TABLE IF NOT EXISTS pending_violators (
        local_id TEXT PRIMARY KEY,
        firstname TEXT NOT NULL,
        middlename TEXT,
        lastname TEXT NOT NULL,
        license TEXT NOT NULL,
        expiry TEXT,
        birthday TEXT,
        gender TEXT,
        nationality TEXT,
        height TEXT,
        weight TEXT,
        prof_non_prof TEXT,
        restriction TEXT,
        profile_photo_local TEXT,
        profile_photo_base64 TEXT,
        sync_status TEXT DEFAULT 'pending',
        sync_attempts INTEGER DEFAULT 0,
        last_sync_error TEXT,
        server_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_violators_status
        ON pending_violators(sync_status);

      CREATE TABLE IF NOT EXISTS pending_vehicles (
        local_id TEXT PRIMARY KEY,
        platenumber TEXT NOT NULL,
        owner TEXT NOT NULL,
        address TEXT,
        make TEXT,
        model TEXT,
        color TEXT,
        marking TEXT,
        sync_status TEXT DEFAULT 'pending',
        sync_attempts INTEGER DEFAULT 0,
        last_sync_error TEXT,
        server_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_vehicles_status
        ON pending_vehicles(sync_status);

      CREATE TABLE IF NOT EXISTS cached_violations (
        violation_id INTEGER PRIMARY KEY,
        violation_code TEXT,
        violation_name TEXT NOT NULL,
        description TEXT,
        fine_amount REAL DEFAULT 0,
        demerit_points INTEGER DEFAULT 0,
        category TEXT,
        cached_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cached_duty_locations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        address TEXT,
        latitude REAL,
        longitude REAL,
        radius INTEGER DEFAULT 100,
        enforcer_id INTEGER,
        schedule TEXT,
        is_active INTEGER DEFAULT 1,
        cached_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cached_violators (
        violator_id INTEGER PRIMARY KEY,
        firstname TEXT,
        middlename TEXT,
        lastname TEXT,
        license TEXT,
        expiry TEXT,
        birthday TEXT,
        gender TEXT,
        nationality TEXT,
        profile_photo TEXT,
        cached_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cached_violators_license
        ON cached_violators(license);

      CREATE TABLE IF NOT EXISTS cached_vehicles (
        vehicle_id INTEGER PRIMARY KEY,
        platenumber TEXT,
        owner TEXT,
        address TEXT,
        make TEXT,
        model TEXT,
        color TEXT,
        marking TEXT,
        cached_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cached_vehicles_plate
        ON cached_vehicles(platenumber);

      CREATE TABLE IF NOT EXISTS sync_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type TEXT NOT NULL,
        entity_local_id TEXT NOT NULL,
        status TEXT NOT NULL,
        message TEXT,
        attempted_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sync_log_time
        ON sync_log(attempted_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sync_log_entity
        ON sync_log(entity_type);

      CREATE TABLE IF NOT EXISTS offline_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  // v2: violator contact info (email, contact number, address)
  if (fromVersion < 2) {
    await db.execAsync(`
      ALTER TABLE pending_violators ADD COLUMN email TEXT;
      ALTER TABLE pending_violators ADD COLUMN contact_number TEXT;
      ALTER TABLE pending_violators ADD COLUMN address TEXT;

      ALTER TABLE cached_violators ADD COLUMN email TEXT;
      ALTER TABLE cached_violators ADD COLUMN contact_number TEXT;
      ALTER TABLE cached_violators ADD COLUMN address TEXT;
    `);
  }

  // v3: cache tables for schedules, tickets, attendance.
  // The full server row is stored in payload_json so new API fields
  // never require another schema migration.
  if (fromVersion < 3) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS cached_schedules (
        schedule_id INTEGER PRIMARY KEY,
        enforcer_id INTEGER,
        duty_location_id INTEGER,
        schedule_date TEXT,
        start_time TEXT,
        end_time TEXT,
        shift_type TEXT,
        duties TEXT,
        status TEXT,
        notes TEXT,
        duty_location_json TEXT,
        enforcer_json TEXT,
        payload_json TEXT NOT NULL,
        cached_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cached_schedules_date
        ON cached_schedules(schedule_date);
      CREATE INDEX IF NOT EXISTS idx_cached_schedules_enforcer
        ON cached_schedules(enforcer_id);

      CREATE TABLE IF NOT EXISTS cached_tickets (
        ticket_id INTEGER PRIMARY KEY,
        ticket_number TEXT,
        violator_id INTEGER,
        vehicle_id INTEGER,
        enforcer_id INTEGER,
        status TEXT,
        violation_datetime TEXT,
        total_fine REAL,
        payload_json TEXT NOT NULL,
        cached_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cached_tickets_status
        ON cached_tickets(status);
      CREATE INDEX IF NOT EXISTS idx_cached_tickets_enforcer
        ON cached_tickets(enforcer_id);

      CREATE TABLE IF NOT EXISTS cached_attendance (
        attendance_id INTEGER PRIMARY KEY,
        enforcer_id INTEGER,
        date TEXT,
        status TEXT,
        payload_json TEXT NOT NULL,
        cached_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cached_attendance_date
        ON cached_attendance(date DESC);
      CREATE INDEX IF NOT EXISTS idx_cached_attendance_enforcer
        ON cached_attendance(enforcer_id);
    `);
  }
}

export async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!_db) await initDatabase();
  return _db!;
}

export async function getSchemaVersion(): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ version: number }>(
    `SELECT version FROM schema_version WHERE id = 1`,
  );
  return row?.version ?? 0;
}

export async function closeDatabase(): Promise<void> {
  if (_db) {
    await _db.closeAsync();
    _db = null;
    _initPromise = null;
  }
}

export const DB_SCHEMA_VERSION = SCHEMA_VERSION;