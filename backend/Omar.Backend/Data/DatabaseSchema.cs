using System;
using System.Data.SQLite;

namespace Omar.Backend.Data
{
    internal sealed class DatabaseSchema
    {
        public const int CurrentVersion = 2;
        private readonly SqliteDatabase _database;

        public DatabaseSchema(SqliteDatabase database)
        {
            _database = database;
        }

        public void Initialize()
        {
            using (var connection = _database.OpenConnection())
            using (var transaction = connection.BeginTransaction())
            {
                Execute(connection, "CREATE TABLE IF NOT EXISTS AppSetting (SettingKey TEXT PRIMARY KEY COLLATE NOCASE, SettingValue TEXT NOT NULL, UpdatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);");
                var version = GetSchemaVersion(connection);
                if (version.HasValue && version.Value > CurrentVersion)
                {
                    throw new InvalidOperationException("Database schema is newer than this application supports.");
                }
                EnsureVersionOneTables(connection);
                if (!version.HasValue)
                {
                    SetSchemaVersion(connection, 1);
                    version = 1;
                }
                if (version.Value < 2)
                {
                    DatabaseMigrations.MigrateToVersion2(connection);
                    SetSchemaVersion(connection, 2);
                }
                EnsureFoundationDefaults(connection);
                transaction.Commit();
            }
        }

        private static void EnsureVersionOneTables(SQLiteConnection connection)
        {
            Execute(connection, "CREATE TABLE IF NOT EXISTS AppSetting (SettingKey TEXT PRIMARY KEY COLLATE NOCASE, SettingValue TEXT NOT NULL, UpdatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);");
            Execute(connection, "CREATE TABLE IF NOT EXISTS Product (ProductId INTEGER PRIMARY KEY AUTOINCREMENT, Code TEXT NOT NULL COLLATE NOCASE, Name TEXT NOT NULL, IsActive INTEGER NOT NULL DEFAULT 1 CHECK(IsActive IN (0,1)), CreatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);");
            Execute(connection, "CREATE UNIQUE INDEX IF NOT EXISTS UX_Product_Code ON Product(Code);");
            Execute(connection, "CREATE TABLE IF NOT EXISTS Customer (CustomerId INTEGER PRIMARY KEY AUTOINCREMENT, Code TEXT NOT NULL COLLATE NOCASE, Name TEXT NOT NULL, IsActive INTEGER NOT NULL DEFAULT 1 CHECK(IsActive IN (0,1)), CreatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);");
            Execute(connection, "CREATE UNIQUE INDEX IF NOT EXISTS UX_Customer_Code ON Customer(Code);");
            Execute(connection, "CREATE TABLE IF NOT EXISTS InventorySequence (SequenceId INTEGER PRIMARY KEY AUTOINCREMENT, SequenceName TEXT NOT NULL COLLATE NOCASE, LastSequenceNumber INTEGER NOT NULL DEFAULT 0 CHECK(LastSequenceNumber >= 0), UpdatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);");
            Execute(connection, "CREATE UNIQUE INDEX IF NOT EXISTS UX_InventorySequence_Name ON InventorySequence(SequenceName);");
            Execute(connection, "CREATE TABLE IF NOT EXISTS InventoryEvent (InventoryEventId INTEGER PRIMARY KEY AUTOINCREMENT, ProductId INTEGER NOT NULL, SequenceNumber INTEGER NOT NULL, EventType TEXT NOT NULL CHECK(EventType IN ('RECEIPT','ISSUE','ADJUSTMENT')), Quantity INTEGER NOT NULL CHECK(Quantity >= 0), UnitCostPiasters INTEGER NOT NULL CHECK(UnitCostPiasters >= 0), EventAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(ProductId) REFERENCES Product(ProductId) ON UPDATE CASCADE ON DELETE RESTRICT);");
            Execute(connection, "CREATE UNIQUE INDEX IF NOT EXISTS UX_InventoryEvent_SequenceNumber ON InventoryEvent(SequenceNumber);");
            Execute(connection, "CREATE INDEX IF NOT EXISTS IX_InventoryEvent_Product ON InventoryEvent(ProductId);");
            Execute(connection, "CREATE TABLE IF NOT EXISTS CustomerLedgerEntry (LedgerEntryId INTEGER PRIMARY KEY AUTOINCREMENT, CustomerId INTEGER NOT NULL, AmountPiasters INTEGER NOT NULL CHECK(AmountPiasters >= 0), EntryType TEXT NOT NULL CHECK(EntryType IN ('DEBIT','CREDIT')), ReferenceType TEXT NOT NULL, ReferenceId TEXT NOT NULL, EntryAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(CustomerId) REFERENCES Customer(CustomerId) ON UPDATE CASCADE ON DELETE RESTRICT);");
            Execute(connection, "CREATE UNIQUE INDEX IF NOT EXISTS UX_CustomerLedgerEntry_Reference ON CustomerLedgerEntry(ReferenceType, ReferenceId);");
            Execute(connection, "CREATE INDEX IF NOT EXISTS IX_CustomerLedgerEntry_Customer ON CustomerLedgerEntry(CustomerId);");
            Execute(connection, "CREATE TABLE IF NOT EXISTS RequestDeduplication (RequestKey TEXT PRIMARY KEY COLLATE NOCASE, RequestType TEXT NOT NULL, FirstSeenAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, ExpiresAtUtc TEXT NOT NULL);");
            Execute(connection, "CREATE INDEX IF NOT EXISTS IX_RequestDeduplication_Expiry ON RequestDeduplication(ExpiresAtUtc);");
            if (GetSchemaVersion(connection) == null)
                SetSchemaVersion(connection, 1);
        }

        private static void EnsureFoundationDefaults(SQLiteConnection connection)
        {
            Execute(connection, "INSERT INTO InventorySequence(SequenceName, LastSequenceNumber) VALUES ('inventory.event',0) ON CONFLICT(SequenceName) DO NOTHING;");
            Execute(connection, "INSERT INTO InventorySequence(SequenceName, LastSequenceNumber) VALUES ('customer.ledger',0) ON CONFLICT(SequenceName) DO NOTHING;");
            DatabaseMigrations.EnsurePhase2Triggers(connection);
        }

        public static int? GetSchemaVersion(SQLiteConnection connection)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "SELECT SettingValue FROM AppSetting WHERE SettingKey='schema.version';";
                var value = command.ExecuteScalar();
                if (value == null) return null;
                int parsed;
                return int.TryParse(value.ToString(), out parsed) ? parsed : (int?)null;
            }
        }

        public static void SetSchemaVersion(SQLiteConnection connection, int version)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "INSERT INTO AppSetting(SettingKey,SettingValue) VALUES ('schema.version',@version) ON CONFLICT(SettingKey) DO UPDATE SET SettingValue=excluded.SettingValue, UpdatedAtUtc=CURRENT_TIMESTAMP;";
                command.Parameters.AddWithValue("@version", version.ToString());
                command.ExecuteNonQuery();
            }
        }

        private static void Execute(SQLiteConnection connection, string sql)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = sql;
                command.ExecuteNonQuery();
            }
        }

        public int GetSchemaVersion()
        {
            using (var connection = _database.OpenConnection())
            {
                return GetSchemaVersion(connection) ?? 0;
            }
        }
    }
}
