using System;
using System.Threading;
using Omar.Backend.Data;
using Omar.Backend.Http;

namespace Omar.Backend
{
    internal static class Program
    {
        private static readonly ManualResetEventSlim Shutdown = new ManualResetEventSlim(false);

        private static void Main(string[] args)
        {
            LocalHttpServer server = null;
            SqliteDatabase database = null;
            try
            {
                var settings = ServerSettings.Load(args);
                database = new SqliteDatabase(settings.DatabasePath);

                if (!database.TestConnection())
                {
                    throw new InvalidOperationException("SQLite connection test failed. See runtime log for details.");
                }

                var schema = new DatabaseSchema(database);
                schema.Initialize();

                server = new LocalHttpServer(settings, database);
                server.Start();
                Console.WriteLine("OMAR Backend " + settings.ApplicationVersion);
                Console.WriteLine("Listening on " + settings.Prefix);
                Console.WriteLine("Database: " + settings.DatabasePath);
                Console.WriteLine("Press Ctrl+C or close the console to stop.");

                Console.CancelKeyPress += (sender, eventArgs) =>
                {
                    eventArgs.Cancel = true;
                    Shutdown.Set();
                };

                var serverThread = new Thread(server.Run);
                serverThread.IsBackground = true;
                serverThread.Start();
                Shutdown.Wait();
            }
            catch (Exception exception)
            {
                RuntimeLog.Error("Startup", exception);
                Console.Error.WriteLine("Backend startup failed: " + exception.Message);
                Environment.ExitCode = 1;
            }
            finally
            {
                if (server != null) server.Dispose();
                if (database != null) database.Dispose();
                Shutdown.Dispose();
                Console.WriteLine("Backend stopped.");
            }
        }
    }
}
