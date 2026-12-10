"""Redis access (Upstash or any Redis in production) with an in-memory stand-in for local development."""
from __future__ import annotations

import time

from . import config


class LocalRedis:
    """Tiny in-memory subset of Redis: enough for sessions and rate limits."""

    def __init__(self):
        self._d = {}

    def _purge(self, k):
        item = self._d.get(k)
        if item and item[1] is not None and item[1] <= time.time():
            del self._d[k]

    def get(self, k):
        self._purge(k)
        item = self._d.get(k)
        return item[0] if item else None

    def set(self, k, v, ex=None, nx=False):
        self._purge(k)
        if nx and k in self._d:
            return None
        self._d[k] = (v, time.time() + ex if ex else None)
        return True

    def delete(self, *keys):
        return sum(1 for k in keys if self._d.pop(k, None) is not None)

    def incr(self, k):
        self._purge(k)
        v, exp = self._d.get(k, (0, None))
        self._d[k] = (int(v) + 1, exp)
        return int(v) + 1

    def expire(self, k, seconds):
        self._purge(k)
        if k in self._d:
            self._d[k] = (self._d[k][0], time.time() + seconds)
            return 1
        return 0

    def ttl(self, k):
        self._purge(k)
        item = self._d.get(k)
        if not item:
            return -2
        if item[1] is None:
            return -1
        return max(0, int(item[1] - time.time()))


_client = None


def r():
    global _client
    if _client is None:
        if config.USE_LOCAL_REDIS:
            _client = LocalRedis()
        else:
            import redis
            _client = redis.Redis.from_url(
                config.REDIS_URL, decode_responses=True,
                socket_connect_timeout=config.REDIS_TIMEOUT, socket_timeout=config.REDIS_TIMEOUT)
    return _client
