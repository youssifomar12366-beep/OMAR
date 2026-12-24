using System;
using System.Globalization;

namespace Omar.Backend.Http
{
    internal static class JsonResponse
    {
        public static string Escape(string value)
        {
            if (value == null) return "";
            return value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n");
        }

        public static string Health(string status, string database, string version, string framework)
        {
            return "{\"status\":\"" + Escape(status) + "\",\"database\":\"" + Escape(database) + "\",\"version\":\"" + Escape(version) + "\",\"framework\":\"" + Escape(framework) + "\"}";
        }

        public static string Error(string error, string message)
        {
            return "{\"error\":\"" + Escape(error) + "\",\"message\":\"" + Escape(message) + "\"}";
        }
    }
}
