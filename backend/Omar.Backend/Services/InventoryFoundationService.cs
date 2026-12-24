using System;
using System.Data.SQLite;

namespace Omar.Backend.Services
{
    internal sealed class InventoryFoundationService
    {
        public void Transfer(SQLiteConnection connection, long productId, long sourceLocationId,
            long destinationLocationId, long quantity, string movementType, long sequenceNumber,
            string operationalDateKey, string referenceType, string referenceId, long? originalEventId)
        {
            if (quantity <= 0) throw new ArgumentOutOfRangeException("quantity", "Quantity must be positive.");
            ValidateMovement(movementType, sourceLocationId, destinationLocationId);
            if (sourceLocationId == destinationLocationId) throw new InvalidOperationException("Source and destination locations must differ.");
            var savepoint = "omar_inventory_" + Guid.NewGuid().ToString("N");
            ExecuteSql(connection, "SAVEPOINT " + savepoint);
            try
            {
                ValidateProductLocation(connection, productId, sourceLocationId);
                ValidateProductLocation(connection, productId, destinationLocationId);
                ValidateMovementLocations(connection, movementType, sourceLocationId, destinationLocationId);
                ValidateReversal(connection, productId, sourceLocationId, destinationLocationId, quantity, originalEventId);

                var sourceBalance = ReadBalance(connection, productId, sourceLocationId);
                if (sourceBalance < quantity) throw new InvalidOperationException("Insufficient inventory at the source location.");

                using (var sourceUpdate = connection.CreateCommand())
                {
                    sourceUpdate.CommandText = "UPDATE InventoryBalance SET Quantity=Quantity-@quantity, UpdatedAtUtc=CURRENT_TIMESTAMP WHERE ProductId=@product AND LocationId=@location AND Quantity>=@quantity;";
                    sourceUpdate.Parameters.AddWithValue("@quantity", quantity);
                    sourceUpdate.Parameters.AddWithValue("@product", productId);
                    sourceUpdate.Parameters.AddWithValue("@location", sourceLocationId);
                    if (sourceUpdate.ExecuteNonQuery() != 1) throw new InvalidOperationException("Source balance changed while transfer was being recorded.");
                }

                using (var destinationUpdate = connection.CreateCommand())
                {
                    destinationUpdate.CommandText = "INSERT INTO InventoryBalance(ProductId,LocationId,Quantity) VALUES(@product,@location,@quantity) ON CONFLICT(ProductId,LocationId) DO UPDATE SET Quantity=Quantity+excluded.Quantity,UpdatedAtUtc=CURRENT_TIMESTAMP;";
                    destinationUpdate.Parameters.AddWithValue("@product", productId);
                    destinationUpdate.Parameters.AddWithValue("@location", destinationLocationId);
                    destinationUpdate.Parameters.AddWithValue("@quantity", quantity);
                    destinationUpdate.ExecuteNonQuery();
                }

                using (var eventCommand = connection.CreateCommand())
                {
                    eventCommand.CommandText = "INSERT INTO InventoryEvent(ProductId,SequenceNumber,EventType,MovementType,Quantity,UnitCostPiasters,SourceLocationId,DestinationLocationId,OperationalDateKey,ReferenceType,ReferenceId,OriginalInventoryEventId,IsReversal) VALUES(@product,@sequence,'ADJUSTMENT',@movement,@quantity,0,@source,@destination,@date,@referenceType,@referenceId,@original,@reversal);";
                    eventCommand.Parameters.AddWithValue("@product", productId);
                    eventCommand.Parameters.AddWithValue("@sequence", sequenceNumber);
                    eventCommand.Parameters.AddWithValue("@movement", movementType);
                    eventCommand.Parameters.AddWithValue("@quantity", quantity);
                    eventCommand.Parameters.AddWithValue("@source", sourceLocationId);
                    eventCommand.Parameters.AddWithValue("@destination", destinationLocationId);
                    eventCommand.Parameters.AddWithValue("@date", operationalDateKey);
                    eventCommand.Parameters.AddWithValue("@referenceType", referenceType);
                    eventCommand.Parameters.AddWithValue("@referenceId", referenceId);
                    eventCommand.Parameters.AddWithValue("@original", originalEventId.HasValue ? (object)originalEventId.Value : DBNull.Value);
                    eventCommand.Parameters.AddWithValue("@reversal", originalEventId.HasValue ? 1 : 0);
                    eventCommand.ExecuteNonQuery();
                }
                ExecuteSql(connection, "RELEASE SAVEPOINT " + savepoint);
            }
            catch
            {
                try { ExecuteSql(connection, "ROLLBACK TO SAVEPOINT " + savepoint); ExecuteSql(connection, "RELEASE SAVEPOINT " + savepoint); } catch { }
                throw;
            }
        }

        private static void ValidateMovement(string movementType, long sourceLocationId, long destinationLocationId)
        {
            if (string.IsNullOrWhiteSpace(movementType)) throw new ArgumentException("Movement type is required.");
            switch (movementType.ToUpperInvariant())
            {
                case "TRANSFER":
                    return;
                case "LOAD":
                case "SALE":
                case "VEHICLE_RETURN":
                case "DAMAGE":
                case "LOSS":
                case "ADJUSTMENT":
                case "REVERSAL":
                    return;
                default:
                    throw new InvalidOperationException("Unsupported foundation inventory movement type.");
            }
        }

        private static void ValidateMovementLocations(SQLiteConnection connection, string movementType, long sourceLocationId, long destinationLocationId)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "SELECT LocationId,LocationType FROM InventoryLocation WHERE LocationId IN (@source,@destination);";
                command.Parameters.AddWithValue("@source", sourceLocationId);
                command.Parameters.AddWithValue("@destination", destinationLocationId);
                var sourceType = ""; var destinationType = "";
                using (var reader = command.ExecuteReader())
                {
                    while (reader.Read())
                    {
                        if (Convert.ToInt64(reader[0]) == sourceLocationId) sourceType = Convert.ToString(reader[1]);
                        else destinationType = Convert.ToString(reader[1]);
                    }
                }
                var normalized = movementType.ToUpperInvariant();
                var valid = normalized == "TRANSFER" ||
                    (normalized == "LOAD" && sourceType == "WAREHOUSE" && destinationType == "VEHICLE") ||
                    (normalized == "SALE" && sourceType == "VEHICLE") ||
                    (normalized == "VEHICLE_RETURN" && sourceType == "VEHICLE" && destinationType == "WAREHOUSE") ||
                    (normalized == "DAMAGE" && sourceType == "VEHICLE") ||
                    (normalized == "LOSS" && sourceType == "WAREHOUSE") ||
                    normalized == "ADJUSTMENT" || normalized == "REVERSAL";
                if (!valid) throw new InvalidOperationException("The movement type and inventory locations are inconsistent.");
            }
        }

        private static void ExecuteSql(SQLiteConnection connection, string sql)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = sql;
                command.ExecuteNonQuery();
            }
        }

        private static void ValidateProductLocation(SQLiteConnection connection, long productId, long locationId)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "SELECT COUNT(*) FROM Product WHERE ProductId=@product AND IsActive=1;";
                command.Parameters.AddWithValue("@product", productId);
                if (Convert.ToInt64(command.ExecuteScalar()) != 1) throw new InvalidOperationException("Product does not exist or is inactive.");

                command.Parameters.Clear();
                command.CommandText = "SELECT COUNT(*) FROM InventoryLocation WHERE LocationId=@location AND IsActive=1;";
                command.Parameters.AddWithValue("@location", locationId);
                if (Convert.ToInt64(command.ExecuteScalar()) != 1) throw new InvalidOperationException("Inventory location does not exist or is inactive.");
            }
        }

        private static void ValidateReversal(SQLiteConnection connection, long productId, long sourceLocationId,
            long destinationLocationId, long quantity, long? originalEventId)
        {
            if (!originalEventId.HasValue) return;
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "SELECT ProductId,DestinationLocationId,SourceLocationId,Quantity FROM InventoryEvent WHERE InventoryEventId=@id;";
                command.Parameters.AddWithValue("@id", originalEventId.Value);
                using (var reader = command.ExecuteReader())
                {
                    if (!reader.Read()) throw new InvalidOperationException("The original inventory event does not exist.");
                    if (Convert.ToInt64(reader[0]) != productId || Convert.ToInt64(reader[1]) != sourceLocationId ||
                        Convert.ToInt64(reader[2]) != destinationLocationId || quantity > Convert.ToInt64(reader[3]))
                        throw new InvalidOperationException("The reversal does not match the original inventory event or exceeds its quantity.");
                }
            }
            using (var reversalTotal = connection.CreateCommand())
            {
                reversalTotal.CommandText = "SELECT COALESCE(SUM(Quantity),0) FROM InventoryEvent WHERE OriginalInventoryEventId=@id AND IsReversal=1;";
                reversalTotal.Parameters.AddWithValue("@id", originalEventId.Value);
                using (var original = connection.CreateCommand())
                {
                    original.CommandText = "SELECT Quantity FROM InventoryEvent WHERE InventoryEventId=@id;";
                    original.Parameters.AddWithValue("@id", originalEventId.Value);
                    var remainingOriginal = Convert.ToInt64(original.ExecuteScalar());
                    var reversed = Convert.ToInt64(reversalTotal.ExecuteScalar());
                    if (reversed + quantity > remainingOriginal)
                        throw new InvalidOperationException("The reversal exceeds the quantity remaining on the original inventory event.");
                }
            }
        }

        private static long ReadBalance(SQLiteConnection connection, long productId, long locationId)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "SELECT COALESCE((SELECT Quantity FROM InventoryBalance WHERE ProductId=@product AND LocationId=@location),0);";
                command.Parameters.AddWithValue("@product", productId);
                command.Parameters.AddWithValue("@location", locationId);
                return Convert.ToInt64(command.ExecuteScalar());
            }
        }
    }
}
