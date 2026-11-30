/** For the container's health check: the app is up. It does not touch the API, so an API outage restarts nothing here. */
export const GET = () => Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
