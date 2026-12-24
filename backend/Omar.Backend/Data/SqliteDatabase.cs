using System;
using System.Data;
using System.Data.SQLite;
using System.IO;

namespace Omar.Backend.Data
{
    internal sealed class SqliteDatabase : IDisposable
    {
        private readonly string _connectionString;
        public string DatabasePath { get; private set; }

        public SqliteDatabase(string databasePath)
        {
            if (string.IsNullOrWhiteSpace(databasePath))
            {
                throw new ArgumentException("Database path is required.", nameof(databasePath));
            }

            DatabasePath = Path.GetFullPath(databasePath);
            Directory.CreateDirectory(Path.GetDirectoryName(DatabasePath));
            var builder = new SQLiteConnectionStringBuilder
            {
                DataSource = DatabasePath,
                FailIfMissing = false,
                ReadOnly = false,
                Version = 3
            };
            _connectionString = builder.ToString();
        }

        public SQLiteConnection OpenConnection()
        {
            var connection = new SQLiteConnection(_connectionString);
            connection.Open();
            using (var command = connection.CreateCommand())
            {
                command.CommandText = "PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;";
                command.ExecuteNonQuery();
            }
            return connection;
        }

        public bool TestConnection()
        {
            try
            {
                using (var connection = OpenConnection())
                {
                    using (var command = connection.CreateCommand())
                    {
                        command.CommandText = "SELECT 1;";
                        return Convert.ToInt32(command.ExecuteScalar()) == 1;
                    }
                }
            }
            catch
            {
                return false;
            }
        }

        public void Dispose()
        {
            SQLiteConnection.ClearAllPools();
        }
    }
}
