"""
manage.py fill_category_dims [--overwrite] [--dry-run]

Проставляє категоріям дефолти габаритів упаковки (catalog/services/category_dims.py).
Той самий код, що і в міграції 0010 — жодного другого шляху виконання.

Навіщо ще й команда, якщо є міграція: категорії приїжджають із таблиці Артура і
з'являються НОВІ вже після деплою. Міграція відпрацює один раз, а команду можна ганяти
скільки завгодно — вона доллє дефолти новим категоріям і не зачепить старі.

  --dry-run    показати, що змінилось би, і відкотити транзакцію
  --overwrite  🔴 ПЕРЕТЕРТИ вже заповнені поля. За замовчуванням значення, виставлені
               в адмінці руками, недоторкані: людина бачила реальну коробку, словник — ні.
"""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand
from django.db import transaction

from catalog.models import Category
from catalog.services.category_dims import DEFAULT_DIMS, fill_category_dims


class Command(BaseCommand):
    help = "Заповнює Category.default_* габаритами упаковки за типом техніки."

    def add_arguments(self, parser: Any) -> None:
        parser.add_argument("--dry-run", action="store_true", help="нічого не зберігати")
        parser.add_argument("--overwrite", action="store_true", help="перетерти вже заповнені поля")

    def handle(self, *args: Any, **options: Any) -> None:
        dry_run = options["dry_run"]
        overwrite = options["overwrite"]

        with transaction.atomic():
            stats = fill_category_dims(Category, overwrite=overwrite)
            if dry_run:
                transaction.set_rollback(True)

        self.stdout.write(
            f"у словнику: {len(DEFAULT_DIMS)} категорій\n"
            f"  заповнено:      {stats['filled']}\n"
            f"  вже було:       {stats['untouched']}\n"
            f"  немає в дереві: {stats['missing']}"
        )
        if dry_run:
            self.stdout.write(self.style.WARNING("--dry-run: зміни відкочено"))
        else:
            self.stdout.write(self.style.SUCCESS("готово"))
