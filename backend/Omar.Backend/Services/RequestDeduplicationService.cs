using System;
using System.Data.SQLite;
using System.Security.Cryptography;
using System.Text;
using System.Collections.Generic;
using System.Web.Script.Serialization;

namespace Omar.Backend.Services
{
    internal sealed class RequestDeduplicationService
    {
        public bool Reserve(SQLiteConnection connection, string requestKey, string operationType, string payload)
        {
            if (string.IsNullOrWhiteSpace(requestKey) || string.IsNullOrWhiteSpace(operationType) || payload == null)
                throw new ArgumentException("Request key, operation type, and payload are required.");

            var hash = Fingerprint(CanonicalizeJson(payload));
            using (var find = connection.CreateCommand())
            {
                find.CommandText = "SELECT RequestType,PayloadHash,Status FROM RequestDeduplication WHERE RequestKey=@key COLLATE NOCASE;";
                find.Parameters.AddWithValue("@key", requestKey);
                using (var reader = find.ExecuteReader())
                {
                    if (reader.Read())
                    {
                        ValidateExisting(reader, operationType, hash);
                        if (!string.Equals(Convert.ToString(reader[2]), "COMPLETED", StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("The operation is processing or has not completed; it was not released automatically.");
                        return false;
                    }
                }
            }

            try
            {
                using (var insert = connection.CreateCommand())
                {
                    insert.CommandText = "INSERT INTO RequestDeduplication(RequestKey,RequestType,PayloadHash,Status,ExpiresAtUtc) VALUES(@key,@type,@hash,'PROCESSING',datetime('now','+30 days'));";
                    insert.Parameters.AddWithValue("@key", requestKey);
                    insert.Parameters.AddWithValue("@type", operationType);
                    insert.Parameters.AddWithValue("@hash", hash);
                    insert.ExecuteNonQuery();
                }
                return true;
            }
            catch (SQLiteException exception)
            {
                if (!IsUniqueConstraint(exception)) throw;
                return Reserve(connection, requestKey, operationType, payload);
            }
        }

        public bool ExecuteOnce(SQLiteConnection connection, string requestKey, string operationType, string payload,
            string resultReferenceType, string resultReferenceId)
        {
            if (string.IsNullOrWhiteSpace(requestKey) || string.IsNullOrWhiteSpace(operationType) || payload == null)
                throw new ArgumentException("Request key, operation type, and payload are required.");

            var hash = Fingerprint(CanonicalizeJson(payload));
            using (var find = connection.CreateCommand())
            {
                find.CommandText = "SELECT RequestType,PayloadHash,Status FROM RequestDeduplication WHERE RequestKey=@key COLLATE NOCASE;";
                find.Parameters.AddWithValue("@key", requestKey);
                using (var reader = find.ExecuteReader())
                {
                    if (reader.Read())
                    {
                        var existingType = Convert.ToString(reader[0]);
                        var existingHash = Convert.ToString(reader[1]);
                        if (!string.Equals(existingType, operationType, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("The request key is already used for another operation type.");
                        if (!string.Equals(existingHash, hash, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("The request key is already used with different content.");
                        if (!string.Equals(Convert.ToString(reader[2]), "COMPLETED", StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("The operation is already in progress or has not completed.");
                        return false;
                    }
                }
            }

            try
            {
                using (var insert = connection.CreateCommand())
                {
                    insert.CommandText = "INSERT INTO RequestDeduplication(RequestKey,RequestType,PayloadHash,Status,ExpiresAtUtc) VALUES(@key,@type,@hash,'PROCESSING',datetime('now','+30 days'));";
                    insert.Parameters.AddWithValue("@key", requestKey);
                    insert.Parameters.AddWithValue("@type", operationType);
                    insert.Parameters.AddWithValue("@hash", hash);
                    insert.ExecuteNonQuery();
                }
            }
            catch (SQLiteException exception)
            {
                if (!IsUniqueConstraint(exception)) throw;
                return ExecuteOnce(connection, requestKey, operationType, payload, resultReferenceType, resultReferenceId);
            }

            Complete(connection, requestKey, resultReferenceType, resultReferenceId);
            return true;
        }

        public void Complete(SQLiteConnection connection, string requestKey, string resultReferenceType, string resultReferenceId)
        {
            if (string.IsNullOrWhiteSpace(resultReferenceType) || string.IsNullOrWhiteSpace(resultReferenceId))
                throw new ArgumentException("A completed operation requires its result reference.");
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "UPDATE RequestDeduplication SET Status='COMPLETED',ResultReferenceType=@resultType,ResultReferenceId=@resultId,UpdatedAtUtc=CURRENT_TIMESTAMP WHERE RequestKey=@key COLLATE NOCASE AND Status='PROCESSING';";
                command.Parameters.AddWithValue("@key", requestKey);
                command.Parameters.AddWithValue("@resultType", resultReferenceType);
                command.Parameters.AddWithValue("@resultId", resultReferenceId);
                if (command.ExecuteNonQuery() != 1) throw new InvalidOperationException("The request reservation could not be completed.");
            }
        }

        public void Release(SQLiteConnection connection, string requestKey)
        {
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "DELETE FROM RequestDeduplication WHERE RequestKey=@key COLLATE NOCASE AND Status='PROCESSING';";
                command.Parameters.AddWithValue("@key", requestKey);
                command.ExecuteNonQuery();
            }
        }

        public static string CanonicalizeJson(string payload)
        {
            var serializer = new JavaScriptSerializer();
            return Canonicalize(serializer.DeserializeObject(payload), serializer);
        }

        private static string Canonicalize(object value, JavaScriptSerializer serializer)
        {
            if (value == null) return "null";
            var dictionary = value as Dictionary<string, object>;
            if (dictionary != null)
            {
                var builder = new StringBuilder();
                builder.Append('{');
                var names = new List<string>(dictionary.Keys);
                names.Sort(StringComparer.Ordinal);
                for (var i = 0; i < names.Count; i++)
                {
                    if (i != 0) builder.Append(',');
                    builder.Append(serializer.Serialize(names[i])).Append(':').Append(Canonicalize(dictionary[names[i]], serializer));
                }
                return builder.Append('}').ToString();
            }
            var array = value as object[];
            if (array != null)
            {
                var builder = new StringBuilder();
                builder.Append('[');
                for (var i = 0; i < array.Length; i++)
                {
                    if (i != 0) builder.Append(',');
                    builder.Append(Canonicalize(array[i], serializer));
                }
                return builder.Append(']').ToString();
            }
            return serializer.Serialize(value);
        }

        private static void ValidateExisting(System.Data.Common.DbDataReader reader, string operationType, string hash)
        {
            var existingType = Convert.ToString(reader[0]);
            var existingHash = Convert.ToString(reader[1]);
            if (!string.Equals(existingType, operationType, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The request key is already used for another operation type.");
            if (!string.Equals(existingHash, hash, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The request key is already used with different content.");
        }

        private static bool IsUniqueConstraint(SQLiteException exception)
        {
            return exception.Message.IndexOf("constraint", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        public static string Fingerprint(string canonicalPayload)
        {
            using (var sha = SHA256.Create())
            {
                var bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(canonicalPayload ?? ""));
                var builder = new StringBuilder(64);
                for (var i = 0; i < bytes.Length; i++) builder.Append(bytes[i].ToString("x2"));
                return builder.ToString();
            }
        }
    }
}
