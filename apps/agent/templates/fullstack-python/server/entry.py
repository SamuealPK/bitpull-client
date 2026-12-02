"""Cloudflare's Python Workers entry point: turns the app's replies into responses. Keep it as it is."""
from workers import Response, WorkerEntrypoint

from app import handle


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        try:
            r = await handle(request, self.env)
        except Exception as err:  # noqa: BLE001
            print("server error:", err)
            return Response('{"error": "Something went wrong on the server."}', status=500, headers={"content-type": "application/json"})
        if r is None:
            return await self.env.ASSETS.fetch(request)
        return Response(r.body, status=r.status, headers=r.headers)
