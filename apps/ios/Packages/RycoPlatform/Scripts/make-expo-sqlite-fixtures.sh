#!/bin/sh
# Rebuilds Tests/RycoPlatformTests/Fixtures: database files written by the SQLite
# that expo-sqlite vendors and compiles into the Expo app, with the statements of
# its kv-store (src/Storage.ts) and of apps/mobile/src/persistence/snapshotDb.ts.
#
# Usage: Scripts/make-expo-sqlite-fixtures.sh <expo-sqlite package> <snapshotDb.ts>
set -eu
sqlite="$1/vendor/sqlite3"
snapshot_db="$2"
fixtures="$(cd "$(dirname "$0")/.." && pwd)/Tests/RycoPlatformTests/Fixtures"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# The table definitions, straight out of the TypeScript source.
sed -n '/^const DDL = `/,/^`;/p' "$snapshot_db" | sed '1s/^const DDL = `//;$d' > "$work/ddl.sql"
grep -q 'environment_envelopes' "$work/ddl.sql"

cat > "$work/make.c" <<'C'
#include "sqlite3.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void exec(sqlite3 *db, const char *sql) {
  char *message = NULL;
  if (exsqlite3_exec(db, sql, NULL, NULL, &message) != SQLITE_OK) {
    fprintf(stderr, "%s\n%s\n", message, sql);
    exit(1);
  }
}

static void copy(const char *from, const char *to) {
  FILE *in = fopen(from, "rb"), *out = fopen(to, "wb");
  if (!in || !out) exit(1);
  int c;
  while ((c = fgetc(in)) != EOF) fputc(c, out);
  fclose(in);
  fclose(out);
}

int main(int argc, char **argv) {
  sqlite3 *kv, *cache;
  char ddl[16384] = {0};
  FILE *file = fopen(argv[1], "rb");
  if (!file || !fread(ddl, 1, sizeof ddl - 1, file)) return 1;

  if (exsqlite3_open("kv", &kv) != SQLITE_OK) return 1;
  exec(kv, "CREATE TABLE IF NOT EXISTS storage (key TEXT PRIMARY KEY NOT NULL, value TEXT);");
  exec(kv, "PRAGMA user_version = 1");
  exec(kv,
       "INSERT INTO storage (key, value) VALUES ('ryco.e2ee.install.v1', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value;"
       "INSERT INTO storage (key, value) VALUES ('ryco.greeting', 'Gr\xc3\xbc\xc3\x9f \xf0\x9f\x91\x8b') ON CONFLICT(key) DO UPDATE SET value = excluded.value;"
       "INSERT INTO storage (key, value) VALUES ('ryco.empty', '') ON CONFLICT(key) DO UPDATE SET value = excluded.value;");
  exsqlite3_close(kv);

  // Copied while open, as a killed app leaves it: the rows are only in the WAL.
  if (exsqlite3_open("cache", &cache) != SQLITE_OK) return 1;
  exec(cache, "PRAGMA journal_mode = WAL;");
  exec(cache, ddl);
  exec(cache, "PRAGMA wal_checkpoint(TRUNCATE)");
  exec(cache, "BEGIN");
  exec(cache,
       "INSERT INTO environment_envelopes (environment_id, schema_version, payload, payload_bytes, thread_count, project_count, updated_at) "
       "VALUES ('env-1', 1, '{\"name\":\"B\xc3\xbcro\"}', 15, 2, 1, 1765432100000);"
       "INSERT INTO environment_threads (environment_id, thread_id, payload, payload_bytes, payload_hash, position) "
       "VALUES ('env-1', 'thread-1', '{}', 2, -123456789, 0);"
       "INSERT INTO environment_thread_bodies (environment_id, thread_id, payload, payload_bytes, payload_hash, sequence) "
       "VALUES ('env-1', 'thread-1', '{}', 2, 7, NULL);");
  exec(cache, "COMMIT");
  copy("kv", argv[2]);
  copy("cache", argv[3]);
  copy("cache-wal", argv[4]);
  puts(exsqlite3_libversion());
  return 0;
}
C

# The flags of ios/ExpoSQLite.podspec that change the library.
cc -I"$sqlite" -DHAVE_USLEEP=1 -DSQLITE_ENABLE_LOCKING_STYLE=0 -DSQLITE_ENABLE_BYTECODE_VTAB=1 \
  -DSQLITE_TEMP_STORE=2 -DSQLITE_ENABLE_SESSION=1 -DSQLITE_ENABLE_PREUPDATE_HOOK=1 \
  -DSQLITE_ENABLE_MATH_FUNCTIONS=1 -DSQLITE_ENABLE_FTS4=1 -DSQLITE_ENABLE_FTS3_PARENTHESIS=1 \
  -DSQLITE_ENABLE_FTS5=1 "$work/make.c" "$sqlite/sqlite3.c" -o "$work/make"

mkdir -p "$fixtures"
cd "$work"
./make ddl.sql "$fixtures/expo-kv.sqlite" "$fixtures/expo-cache.sqlite" \
  "$fixtures/expo-cache.sqlite-wal"
