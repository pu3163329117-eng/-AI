import asyncio
from types import SimpleNamespace

import backend.concurrency as concurrency
from backend.scripts.beta_capacity_probe import percentile


def test_invite_limit_bounds_complete_response_and_cleanup(monkeypatch):
    monkeypatch.setattr(concurrency, 'load_access_settings', lambda: SimpleNamespace(mode='invite'))
    async def run():
        active = maximum = 0
        async def downstream(scope, receive, send):
            nonlocal active, maximum
            active += 1
            maximum = max(maximum, active)
            await asyncio.sleep(.005)
            active -= 1
        bounded = concurrency.BetaConcurrencyLimit(downstream, maximum=3)
        await asyncio.gather(*(bounded({'type': 'http', 'path': '/api/v1/lessons'}, None, None) for _ in range(30)))
        assert maximum == 3 and active == 0
    asyncio.run(run())


def test_overload_is_bounded_503_and_health_remains_available(monkeypatch):
    monkeypatch.setattr(concurrency, 'load_access_settings', lambda: SimpleNamespace(mode='invite'))
    async def run():
        entered, release = asyncio.Event(), asyncio.Event()
        health = []
        async def downstream(scope, receive, send):
            if scope['path'] == '/api/health':
                health.append(True)
                return
            entered.set()
            await release.wait()
        bounded = concurrency.BetaConcurrencyLimit(downstream, maximum=1, queue_seconds=.01)
        owner = asyncio.create_task(bounded({'type': 'http', 'path': '/api/v1/lessons'}, None, None))
        await entered.wait()
        messages = []
        async def send(message):
            messages.append(message)
        await bounded({'type': 'http', 'path': '/api/v1/lessons'}, None, send)
        assert messages[0]['status'] == 503
        assert (b'retry-after', b'2') in messages[0]['headers']
        await bounded({'type': 'http', 'path': '/api/health'}, None, None)
        assert health == [True]
        release.set()
        await owner
    asyncio.run(run())


def test_capacity_report_percentiles_do_not_invent_samples():
    assert percentile([], .95) == 0
    assert percentile([5, 1, 3, 2, 4], .95) == 5
