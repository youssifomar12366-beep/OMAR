using System;
using System.Configuration;
using System.IO;

namespace Omar.Backend
{
    internal static class RuntimeLog
    {
        private static readonly string LogDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OMAR", "Logs");

        public static void Error(string context, Exception exception)
        {
            try
            {
                Directory.CreateDirectory(LogDirectory);
                var line = string.Format("{0:u} [{1}] {2}: {3}{4}", DateTime.UtcNow, Environment.MachineName, context, exception.Message, Environment.NewLine);
                File.AppendAllText(Path.Combine(LogDirectory, "omar-backend.log"), line);
            }
            catch
            {
                // Logging must never prevent orderly shutdown.
            }
        }
    }
}
