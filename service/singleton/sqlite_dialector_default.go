package singleton

import (
	"database/sql"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func openSQLiteDialector(path string) gorm.Dialector {
	registerSQLiteWALDriver()
	dsn := buildSQLiteWALDSN(path)

	sqlDB, err := sql.Open(sqliteWALDriverName, dsn)
	if err != nil {
		return sqlite.New(sqlite.Config{
			DriverName: "sqlite3",
			DSN:        dsn,
		})
	}
	configureSQLitePool(sqlDB, path)

	return sqlite.New(sqlite.Config{
		DriverName: sqliteWALDriverName,
		DSN:        dsn,
		Conn:       sqlDB,
	})
}
