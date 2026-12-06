"""Cloudflare's Python Workers entry point: turns the app's replies into responses, runs scheduled tasks and reports
errors to BitPull's "Backend" page. Keep it as it is."""
from urllib.parse import urlparse

from workers import Response, WorkerEntrypoint

from app import handle
from bitpull import cron_run_now, log_error, run_scheduled


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        try:
            if request.method == "POST" and urlparse(request.url).path == "/api/__bitpull/cron":
                r = await cron_run_now(request, self.env)
            else:
                r = await handle(request, self.env)
        except Exception as err:  # noqa: BLE001
            await log_error(self.env, err, request)
            return Response('{"error": "Something went wrong on the server."}', status=500, headers={"content-type": "application/json"})
        if r is None:
            return await self.env.ASSETS.fetch(request)
        return Response(r.body, status=r.status, headers=r.headers)

    async def scheduled(self, controller, *args):
        await run_scheduled(self.env, getattr(controller, "scheduledTime", None))
