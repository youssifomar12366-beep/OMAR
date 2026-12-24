using System;
using System.Data.SQLite;

namespace Omar.Backend.Data
{
    internal static class DatabaseMigrations
    {
        public static void MigrateToVersion2(SQLiteConnection connection)
        {
            Execute(connection, "CREATE TABLE InventoryLocation (LocationId INTEGER PRIMARY KEY AUTOINCREMENT, Code TEXT NOT NULL COLLATE NOCASE, Name TEXT NOT NULL, LocationType TEXT NOT NULL CHECK(LocationType IN ('WAREHOUSE','VEHICLE')), VehicleReferenceId TEXT NULL, IsActive INTEGER NOT NULL DEFAULT 1 CHECK(IsActive IN (0,1)), UNIQUE(Code));");
            Execute(connection, "INSERT OR IGNORE INTO InventoryLocation(Code,Name,LocationType) VALUES ('MAIN-WAREHOUSE','المخزن الرئيسي','WAREHOUSE');");

            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN MovementType TEXT NOT NULL DEFAULT 'ADJUSTMENT';");
            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN SourceLocationId INTEGER NULL REFERENCES InventoryLocation(LocationId);");
            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN DestinationLocationId INTEGER NULL REFERENCES InventoryLocation(LocationId);");
            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN OperationalDateKey TEXT NULL;");
            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN ReferenceType TEXT NOT NULL DEFAULT 'LEGACY';");
            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN ReferenceId TEXT NOT NULL DEFAULT 'LEGACY';");
            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN OriginalInventoryEventId INTEGER NULL REFERENCES InventoryEvent(InventoryEventId);");
            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN IsReversal INTEGER NOT NULL DEFAULT 0 CHECK(IsReversal IN (0,1));");
            Execute(connection, "ALTER TABLE InventoryEvent ADD COLUMN CreatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP;");

            Execute(connection, "CREATE TABLE IF NOT EXISTS InventoryBalance (ProductId INTEGER NOT NULL, LocationId INTEGER NOT NULL, Quantity INTEGER NOT NULL DEFAULT 0 CHECK(Quantity >= 0), UpdatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(ProductId,LocationId), FOREIGN KEY(ProductId) REFERENCES Product(ProductId) ON UPDATE CASCADE ON DELETE RESTRICT, FOREIGN KEY(LocationId) REFERENCES InventoryLocation(LocationId) ON UPDATE CASCADE ON DELETE RESTRICT);");

            Execute(connection, "CREATE TABLE IF NOT EXISTS InventoryLot (InventoryLotId INTEGER PRIMARY KEY AUTOINCREMENT, ProductId INTEGER NOT NULL, SourceReferenceType TEXT NOT NULL, SourceReferenceId TEXT NOT NULL, SequenceNumber INTEGER NOT NULL UNIQUE, QuantityOriginal INTEGER NOT NULL CHECK(QuantityOriginal >= 0), QuantityRemaining INTEGER NOT NULL CHECK(QuantityRemaining >= 0), UnitCostPiasters INTEGER NOT NULL CHECK(UnitCostPiasters >= 0), ReceivedAtOperationalDate TEXT NOT NULL, CreatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, CHECK(QuantityRemaining <= QuantityOriginal), FOREIGN KEY(ProductId) REFERENCES Product(ProductId) ON UPDATE CASCADE ON DELETE RESTRICT);");
            Execute(connection, "CREATE TABLE IF NOT EXISTS InventoryLotConsumption (ConsumptionId INTEGER PRIMARY KEY AUTOINCREMENT, InventoryLotId INTEGER NOT NULL, InventoryEventId INTEGER NOT NULL, Quantity INTEGER NOT NULL CHECK(Quantity > 0), UnitCostPiasters INTEGER NOT NULL CHECK(UnitCostPiasters >= 0), CreatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(InventoryLotId,InventoryEventId), FOREIGN KEY(InventoryLotId) REFERENCES InventoryLot(InventoryLotId), FOREIGN KEY(InventoryEventId) REFERENCES InventoryEvent(InventoryEventId));");

            Execute(connection, "CREATE INDEX IF NOT EXISTS IX_InventoryEvent_ProductLocation ON InventoryEvent(ProductId,DestinationLocationId,SourceLocationId);");
            Execute(connection, "CREATE INDEX IF NOT EXISTS IX_InventoryEvent_Sequence ON InventoryEvent(SequenceNumber);");
            Execute(connection, "CREATE INDEX IF NOT EXISTS IX_InventoryLot_FIFO ON InventoryLot(ProductId,SequenceNumber,InventoryLotId);");

            Execute(connection, "ALTER TABLE CustomerLedgerEntry ADD COLUMN MovementType TEXT NOT NULL DEFAULT 'LEGACY';");
            Execute(connection, "ALTER TABLE CustomerLedgerEntry ADD COLUMN SignedAmountPiasters INTEGER NOT NULL DEFAULT 0;");
            Execute(connection, "ALTER TABLE CustomerLedgerEntry ADD COLUMN OperationalDateKey TEXT NULL;");
            Execute(connection, "ALTER TABLE CustomerLedgerEntry ADD COLUMN OriginalLedgerEntryId INTEGER NULL REFERENCES CustomerLedgerEntry(LedgerEntryId);");
            Execute(connection, "ALTER TABLE CustomerLedgerEntry ADD COLUMN IsReversal INTEGER NOT NULL DEFAULT 0 CHECK(IsReversal IN (0,1));");

            Execute(connection, "UPDATE CustomerLedgerEntry SET MovementType=CASE WHEN EntryType='DEBIT' THEN 'SALE' ELSE 'PAYMENT' END, SignedAmountPiasters=CASE WHEN EntryType='DEBIT' THEN AmountPiasters ELSE -AmountPiasters END;");
            Execute(connection, "DROP INDEX IF EXISTS UX_CustomerLedgerEntry_Reference;");
            Execute(connection, "CREATE UNIQUE INDEX UX_CustomerLedgerReference_Movement ON CustomerLedgerEntry(ReferenceType,ReferenceId,MovementType);");

            Execute(connection, "ALTER TABLE RequestDeduplication ADD COLUMN PayloadHash TEXT NOT NULL DEFAULT '';");
            Execute(connection, "ALTER TABLE RequestDeduplication ADD COLUMN Status TEXT NOT NULL DEFAULT 'COMPLETED';");
            Execute(connection, "ALTER TABLE RequestDeduplication ADD COLUMN ResultReferenceType TEXT NULL;");
            Execute(connection, "ALTER TABLE RequestDeduplication ADD COLUMN ResultReferenceId TEXT NULL;");
            Execute(connection, "ALTER TABLE RequestDeduplication ADD COLUMN UpdatedAtUtc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP;");

            Execute(connection, "CREATE INDEX IF NOT EXISTS IX_RequestDeduplication_Operation_Fingerprint ON RequestDeduplication(RequestType,PayloadHash);");
            Execute(connection, "CREATE INDEX IF NOT EXISTS IX_CustomerLedgerEntry_CustomerSequence ON CustomerLedgerEntry(CustomerId,LedgerEntryId);");
            EnsurePhase2Triggers(connection);
        }

        public static void EnsurePhase2Triggers(SQLiteConnection connection)
        {
            Execute(connection, "DROP TRIGGER IF EXISTS TR_CustomerLedger_SignedAmount_Insert;");
            Execute(connection, "DROP TRIGGER IF EXISTS TR_CustomerLedger_SignedAmount_Update;");
            Execute(connection, "CREATE TRIGGER TR_CustomerLedger_SignedAmount_Insert BEFORE INSERT ON CustomerLedgerEntry WHEN (NEW.SignedAmountPiasters > 0 AND (NEW.EntryType != 'DEBIT' OR NEW.AmountPiasters != NEW.SignedAmountPiasters)) OR (NEW.SignedAmountPiasters < 0 AND (NEW.EntryType != 'CREDIT' OR NEW.AmountPiasters != -NEW.SignedAmountPiasters)) OR NEW.SignedAmountPiasters = 0 BEGIN SELECT RAISE(ABORT, 'Invalid signed customer ledger amount'); END;");
            Execute(connection, "CREATE TRIGGER TR_CustomerLedger_SignedAmount_Update BEFORE UPDATE OF SignedAmountPiasters,AmountPiasters,EntryType ON CustomerLedgerEntry BEGIN SELECT CASE WHEN (NEW.SignedAmountPiasters > 0 AND (NEW.EntryType != 'DEBIT' OR NEW.AmountPiasters != NEW.SignedAmountPiasters)) OR (NEW.SignedAmountPiasters < 0 AND (NEW.EntryType != 'CREDIT' OR NEW.AmountPiasters != -NEW.SignedAmountPiasters)) OR NEW.SignedAmountPiasters = 0 THEN RAISE(ABORT,'Invalid signed customer ledger amount') END; END;");
            Execute(connection, "CREATE TRIGGER IF NOT EXISTS TR_InventoryEvent_InvalidTransfer BEFORE INSERT ON InventoryEvent WHEN NEW.MovementType NOT IN ('OPENING','RECEIPT','TRANSFER','LOAD','SALE','CUSTOMER_RETURN','VEHICLE_RETURN','DAMAGE','LOSS','GAIN','ADJUSTMENT','REVERSAL') BEGIN SELECT RAISE(ABORT,'Invalid inventory movement type'); END;");
        }

        private static void Execute(SQLiteConnection connection, string sql)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = sql;
                command.ExecuteNonQuery();
            }
        }
    }
}
