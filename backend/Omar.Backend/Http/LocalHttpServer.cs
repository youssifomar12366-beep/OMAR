using System;
using System.IO;
using System.Net;
using System.Text;
using Omar.Backend.Data;

namespace Omar.Backend.Http
{
    internal sealed class LocalHttpServer : IDisposable
    {
        private readonly HttpListener _listener = new HttpListener();
        private readonly SqliteDatabase _database;
        private readonly ServerSettings _settings;
        private volatile bool _running;

        public LocalHttpServer(ServerSettings settings, SqliteDatabase database)
        {
            _settings = settings;
            _database = database;
            _listener.Prefixes.Add(settings.Prefix);
        }

        public void Start()
        {
            _listener.Start();
            _running = true;
        }

        public void Run()
        {
            while (_running)
            {
                try
                {
                    var context = _listener.GetContext();
                    Handle(context);
                }
                catch (Exception exception)
                {
                    if (!_running) return;
                    RuntimeLog.Error("HTTP request loop", exception);
                }
            }
        }

        private void Handle(HttpListenerContext context)
        {
            try
            {
                if (!string.Equals(context.Request.HttpMethod, "GET", StringComparison.OrdinalIgnoreCase))
                {
                    Write(context, HttpStatusCode.MethodNotAllowed, "method_not_allowed", "Only GET is supported.");
                    return;
                }

                if (!string.Equals(context.Request.Url.AbsolutePath, "/api/health", StringComparison.OrdinalIgnoreCase))
                {
                    Write(context, HttpStatusCode.NotFound, "not_found", "The requested path does not exist.");
                    return;
                }

                bool databaseConnected = _database.TestConnection();
                var status = databaseConnected ? "ok" : "degraded";
                var database = databaseConnected ? "connected" : "disconnected";
                var body = JsonResponse.Health(status, database, _settings.ApplicationVersion, "NET Framework 4.8; x86");
                WriteResponse(context, databaseConnected ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable, "application/json; charset=utf-8", body);
            }
            catch (Exception exception)
            {
                RuntimeLog.Error("HTTP request handling", exception);
                Write(context, HttpStatusCode.InternalServerError, "internal_error", "An internal server error occurred.");
            }
        }

        private static void Write(HttpListenerContext context, HttpStatusCode status, string error, string message)
        {
            WriteResponse(context, status, "application/json; charset=utf-8", JsonResponse.Error(error, message));
        }

        private static void WriteResponse(HttpListenerContext context, HttpStatusCode status, string contentType, string body)
        {
            var bytes = Encoding.UTF8.GetBytes(body);
            context.Response.StatusCode = (int)status;
            context.Response.ContentType = contentType;
            context.Response.ContentLength64 = bytes.Length;
            context.Response.OutputStream.Write(bytes, 0, bytes.Length);
            context.Response.Close();
        }

        public void Dispose()
        {
            Stop();
            _listener.Close();
        }

        public void Stop()
        {
            if (!_running) return;
            _running = false;
            try { _listener.Stop(); } catch { }
        }
    }
}
