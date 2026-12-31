package db

import (
	"context"
	"path/filepath"
	"sync"
	"testing"

	"auroraops/internal/config"
)

func TestSQLiteDSNWithPragmas(t *testing.T) {
	if got := sqliteDSNWithPragmas(":memory:"); got != ":memory:" {
		t.Fatalf("expected :memory: unchanged, got %q", got)
	}
	got := sqliteDSNWithPragmas("/tmp/test.db")
	for _, want := range []string{
		"_pragma=busy_timeout(5000)",
		"_pragma=journal_mode(WAL)",
		"_pragma=synchronous(NORMAL)",
		"_pragma=foreign_keys(1)",
	} {
		if !containsStr(got, want) {
			t.Fatalf("expected %q in %q", want, got)
		}
	}
	existing := sqliteDSNWithPragmas("/tmp/test.db?_pragma=busy_timeout(9000)")
	if containsStr(existing, "busy_timeout(5000)") {
		t.Fatalf("should not overwrite existing busy_timeout: %q", existing)
	}
}

func containsStr(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

func TestOpenSQLitePooledConnectionsInheritBusyTimeout(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "concurrent.db")
	gdb, err := Open(config.DatabaseConfig{
		Driver:   "sqlite",
		DSN:      dbPath,
		LogLevel: "silent",
	})
	if err != nil {
		t.Fatalf("Open sqlite: %v", err)
	}
	sqlDB, err := gdb.DB()
	if err != nil {
		t.Fatalf("sqlDB: %v", err)
	}
	defer sqlDB.Close()

	if err := gdb.Exec(`CREATE TABLE kv (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT, v TEXT)`).Error; err != nil {
		t.Fatalf("create table: %v", err)
	}

	// Open 4 distinct pooled connections simultaneously and check busy_timeout on each.
	ctx := context.Background()
	conns := make([]interface{ Close() error }, 0, 4)
	for i := 0; i < 4; i++ {
		c, err := sqlDB.Conn(ctx)
		if err != nil {
			t.Fatalf("conn %d: %v", i, err)
		}
		conns = append(conns, c)
		var timeout int
		if err := c.QueryRowContext(ctx, "PRAGMA busy_timeout;").Scan(&timeout); err != nil {
			t.Fatalf("conn %d pragma busy_timeout: %v", i, err)
		}
		if timeout != 5000 {
			t.Fatalf("conn %d expected busy_timeout=5000, got %d", i, timeout)
		}
	}
	for _, c := range conns {
		_ = c.Close()
	}

	// Stress concurrent writers across pool connections and verify zero SQLITE_BUSY.
	var wg sync.WaitGroup
	errCh := make(chan error, 64)
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < 10; i++ {
				if err := gdb.Exec(`INSERT INTO kv(k, v) VALUES(?, ?)`, "k", "v").Error; err != nil {
					errCh <- err
					return
				}
			}
		}(g)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("unexpected concurrent sqlite write error: %v", err)
	}
}
