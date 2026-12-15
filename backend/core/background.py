"""Довгі задачі без воркера — у фоновому потоці web-процесу.

НАВІЩО. На Heroku немає ні Redis, ні воркера (режим економії, config/settings/heroku.py),
тому Celery працює в eager: `.delay()` виконується ВСЕРЕДИНІ HTTP-запиту. Роутер Heroku ріже
запит на 30 с (H12), а повний прогін прайсу з фото триває хвилини — менеджер бачив би
«Application error» на прогоні, який насправді йде.

`settings.BACKGROUND_THREADS=True` → потік. Інакше (локально, тести, прод з воркером) —
звичайний `.delay()`, тобто поведінка не змінюється.

⚠️ Потік гине разом з дино (деплой, щодобовий рестарт). Тому сюди йдуть ЛИШЕ задачі, чий
   незроблений залишок записаний у БД і добирається наступним запуском: синк ідемпотентний,
   фото — `downloaded_at IS NULL`, денорм — `denorm_dirty`.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

from django.conf import settings
from django.db import close_old_connections, connections

log = logging.getLogger(__name__)

__all__ = ["dispatch"]

_lock = threading.Lock()
#: key → чи просили запустити ще раз, поки задача вже йшла.
_running: dict[str, bool] = {}


def dispatch(task: Any, *, single: str = "", **kwargs: Any) -> None:
    """Запустити Celery-задачу, не тримаючи HTTP-запит.

    `single` — ключ «не більше одного потоку»: повторний виклик під час роботи не плодить
    другий потік, а просить перший пройтись ще раз після завершення. Без повтору загубилась
    би зміна, зроблена вже після того, як задача прочитала свій список.
    """
    if not getattr(settings, "BACKGROUND_THREADS", False):
        task.delay(**kwargs)
        return

    if single:
        with _lock:
            if single in _running:
                _running[single] = True
                return
            _running[single] = False

    # Не daemon: у `manage.py`-команді процес має дочекатись роботи, а не обірвати її.
    threading.Thread(
        target=_run, args=(task, single, kwargs), name=f"bg-{single or task.name}"
    ).start()


def _run(task: Any, single: str, kwargs: dict[str, Any]) -> None:
    while True:
        close_old_connections()
        try:
            task.delay(**kwargs)  # eager: виконується тут, у цьому потоці
        except Exception:
            log.exception("Фонова задача %s впала", task.name)
        finally:
            # З'єднання потоку ніхто інший не закриє, а в essential-0 їх усього 20.
            connections.close_all()

        if not single:
            return
        with _lock:
            if not _running[single]:
                del _running[single]
                return
            _running[single] = False
