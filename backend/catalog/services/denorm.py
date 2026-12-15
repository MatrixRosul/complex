"""Запуск перебудови денормалізованих полів товару (specs_json, filter_tokens, FTS).

Сама перебудова живе в `sync.services.rebuild_denorm`. Тут — лише «коли і як її запустити»,
окремо від синку, бо `catalog` не має імпортувати `sync` на старті (цикл моделей).
"""

from __future__ import annotations

from django.db import transaction

__all__ = ["schedule_dirty_rebuild"]


def schedule_dirty_rebuild() -> None:
    """Після коміту перебудувати ВСІ товари з `denorm_dirty=True` — у фоні, одним потоком."""

    def start() -> None:
        from core.background import dispatch
        from sync.tasks import rebuild_dirty_products

        dispatch(rebuild_dirty_products, single="denorm")

    transaction.on_commit(start)
