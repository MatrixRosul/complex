"""Фонові задачі без воркера: не тримають запит, не плодять потоків, не гублять повтор."""

from __future__ import annotations

import threading

import pytest

from core import background


class FakeTask:
    name = "fake"

    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.gate = threading.Event()
        self.started = threading.Event()

    def delay(self, **kwargs) -> None:
        self.calls.append(kwargs)
        self.started.set()
        self.gate.wait(5)


def _join() -> None:
    for t in threading.enumerate():
        if t.name.startswith("bg-"):
            t.join(5)


@pytest.fixture(autouse=True)
def _no_db(monkeypatch) -> None:
    monkeypatch.setattr(background, "close_old_connections", lambda: None)
    monkeypatch.setattr(background.connections, "close_all", lambda: None)


def test_plain_delay_when_worker_exists(settings) -> None:
    settings.BACKGROUND_THREADS = False
    task = FakeTask()
    task.gate.set()
    background.dispatch(task, x=1)
    assert task.calls == [{"x": 1}]


def test_single_task_reruns_once_instead_of_second_thread(settings) -> None:
    settings.BACKGROUND_THREADS = True
    task = FakeTask()
    background.dispatch(task, single="k")
    assert task.started.wait(5)
    background.dispatch(task, single="k")  # прийшло під час роботи
    background.dispatch(task, single="k")
    assert len(task.calls) == 1, "другий потік не створюється"
    task.gate.set()
    _join()
    assert len(task.calls) == 2, "але зміна, зроблена під час роботи, не губиться"
    assert background._running == {}
