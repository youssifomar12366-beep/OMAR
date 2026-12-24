using System;
using System.Data.SQLite;
using Omar.Backend.Data;

namespace Omar.Backend.Services
{
    internal sealed class SequenceAllocator
    {
        public long Allocate(SQLiteConnection connection, string sequenceName)
        {
            if (string.IsNullOrWhiteSpace(sequenceName))
                throw new ArgumentException("Sequence name is required.", nameof(sequenceName));

            using (var insert = connection.CreateCommand())
            {
                insert.CommandText = "INSERT OR IGNORE INTO InventorySequence(SequenceName,LastSequenceNumber) VALUES (@name,0);";
                insert.Parameters.AddWithValue("@name", sequenceName);
                insert.ExecuteNonQuery();
            }

            using (var update = connection.CreateCommand())
            {
                update.CommandText = "UPDATE InventorySequence SET LastSequenceNumber=LastSequenceNumber+1, UpdatedAtUtc=CURRENT_TIMESTAMP WHERE SequenceName=@name COLLATE NOCASE;";
                update.Parameters.AddWithValue("@name", sequenceName);
                if (update.ExecuteNonQuery() != 1) throw new InvalidOperationException("Sequence allocation failed.");
            }

            using (var read = connection.CreateCommand())
            {
                read.CommandText = "SELECT LastSequenceNumber FROM InventorySequence WHERE SequenceName=@name COLLATE NOCASE;";
                read.Parameters.AddWithValue("@name", sequenceName);
                return Convert.ToInt64(read.ExecuteScalar());
            }
        }
    }
}
