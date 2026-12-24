using System;
using System.Data.SQLite;

namespace Omar.Backend.Services
{
    internal sealed class CustomerLedgerFoundationService
    {
        public void AddEntry(SQLiteConnection connection, long customerId, string movementType, long signedAmountPiasters,
            string operationalDateKey, string referenceType, string referenceId, long? originalEntryId)
        {
            if (signedAmountPiasters == 0) throw new ArgumentException("A customer ledger amount cannot be zero.");
            if (string.IsNullOrWhiteSpace(operationalDateKey)) throw new ArgumentException("Operational date is required.");
            if (string.IsNullOrWhiteSpace(referenceType) || string.IsNullOrWhiteSpace(referenceId)) throw new ArgumentException("Ledger reference is required.");

            using (var customer = connection.CreateCommand())
            {
                customer.CommandText = "SELECT COUNT(*) FROM Customer WHERE CustomerId=@id AND IsActive=1;";
                customer.Parameters.AddWithValue("@id", customerId);
                if (Convert.ToInt64(customer.ExecuteScalar()) != 1) throw new InvalidOperationException("Customer does not exist or is inactive.");
            }

            if (originalEntryId.HasValue)
            {
                using (var original = connection.CreateCommand())
                {
                    original.CommandText = "SELECT CustomerId FROM CustomerLedgerEntry WHERE LedgerEntryId=@id;";
                    original.Parameters.AddWithValue("@id", originalEntryId.Value);
                    var found = original.ExecuteScalar();
                    if (found == null || Convert.ToInt64(found) != customerId)
                        throw new InvalidOperationException("The reversal does not belong to the original customer ledger entry.");

                    original.Parameters.Clear();
                    original.CommandText = "SELECT SignedAmountPiasters FROM CustomerLedgerEntry WHERE LedgerEntryId=@id;";
                    original.Parameters.AddWithValue("@id", originalEntryId.Value);
                    var originalSigned = Convert.ToInt64(original.ExecuteScalar());
                    if ((originalSigned > 0 && signedAmountPiasters >= 0) || (originalSigned < 0 && signedAmountPiasters <= 0))
                        throw new InvalidOperationException("A reversal must have the opposite signed direction.");
                    if (Math.Abs(signedAmountPiasters) > Math.Abs(originalSigned))
                        throw new InvalidOperationException("A reversal cannot exceed the original signed amount.");

                    original.Parameters.Clear();
                    original.CommandText = "SELECT COALESCE(SUM(ABS(SignedAmountPiasters)),0) FROM CustomerLedgerEntry WHERE OriginalLedgerEntryId=@id AND IsReversal=1;";
                    original.Parameters.AddWithValue("@id", originalEntryId.Value);
                    var reversedAmount = Convert.ToInt64(original.ExecuteScalar());
                    if (reversedAmount + Math.Abs(signedAmountPiasters) > Math.Abs(originalSigned))
                        throw new InvalidOperationException("The reversal exceeds the amount remaining on the original customer ledger entry.");
                }
            }

            using (var command = connection.CreateCommand())
            {
                command.CommandText = "INSERT INTO CustomerLedgerEntry(CustomerId,AmountPiasters,EntryType,MovementType,SignedAmountPiasters,OperationalDateKey,ReferenceType,ReferenceId,OriginalLedgerEntryId,IsReversal) VALUES(@customer,@amount,@entryType,@movement,@signed,@date,@referenceType,@referenceId,@original,@reversal);";
                command.Parameters.AddWithValue("@customer", customerId);
                command.Parameters.AddWithValue("@amount", Math.Abs(signedAmountPiasters));
                command.Parameters.AddWithValue("@entryType", signedAmountPiasters > 0 ? "DEBIT" : "CREDIT");
                command.Parameters.AddWithValue("@movement", movementType);
                command.Parameters.AddWithValue("@signed", signedAmountPiasters);
                command.Parameters.AddWithValue("@date", operationalDateKey);
                command.Parameters.AddWithValue("@referenceType", referenceType);
                command.Parameters.AddWithValue("@referenceId", referenceId);
                command.Parameters.AddWithValue("@original", originalEntryId.HasValue ? (object)originalEntryId.Value : DBNull.Value);
                command.Parameters.AddWithValue("@reversal", originalEntryId.HasValue ? 1 : 0);
                command.ExecuteNonQuery();
            }
        }
    }
}
