using System;
using System.Configuration;
using System.IO;

namespace Omar.Backend
{
    internal sealed class ServerSettings
    {
        public string Prefix { get; private set; }
        public string DatabasePath { get; private set; }
        public string ApplicationVersion { get; private set; }

        public static ServerSettings Load(string[] args)
        {
            var prefix = ConfigurationManager.AppSettings["ServerPrefix"] ?? "http://127.0.0.1:5080/";
            var pathValue = ConfigurationManager.AppSettings["DatabasePath"] ?? @"%LOCALAPPDATA%\OMAR\Data\omar.db";
            pathValue = Environment.ExpandEnvironmentVariables(pathValue);

            if (!Path.IsPathRooted(pathValue))
            {
                pathValue = Path.GetFullPath(pathValue);
            }

            var settings = new ServerSettings
            {
                Prefix = prefix,
                DatabasePath = pathValue,
                ApplicationVersion = ConfigurationManager.AppSettings["ApplicationVersion"] ?? "1.0.0"
            };
            if (args != null)
            {
                for (var i = 0; i < args.Length - 1; i++)
                {
                    if (string.Equals(args[i], "--database", StringComparison.OrdinalIgnoreCase)) settings.DatabasePath = Environment.ExpandEnvironmentVariables(args[i + 1]);
                    if (string.Equals(args[i], "--prefix", StringComparison.OrdinalIgnoreCase)) settings.Prefix = args[i + 1];
                }
            }

            var uri = new Uri(settings.Prefix);
            if (!uri.Host.Equals("127.0.0.1", StringComparison.OrdinalIgnoreCase) &&
                !uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("ServerPrefix must be bound to 127.0.0.1 or localhost.");
            }

            return settings;
        }
    }
}
