"""Зріз безладу в характеристиках: що з чим зливати, перш ніж вмикати фільтри.

⚠️ НАВІЩО. Характеристики збирались ШІ з різних джерел, і кожне формулювання заводило
НОВУ характеристику: «Рівень шуму», «Рівень шуму (віджим)», «Рівень шуму (макс/мін)».
Те саме всередині значень: «Функція пари» й «Приготування на пару» — одна функція,
два рядки. Фільтр їх не поєднає, бо для бази це різні сутності.

Злиття в проєкті вже є (адмінка → дія «Злити з…», `services/merge.py`), і синоніми в
`AttributeOption.aliases` теж. Бракувало рівно одного — СПИСКУ, що саме зливати. Команда
його і будує.

КОМАНДА НІЧОГО НЕ ЗМІНЮЄ. Тільки читає й друкує (або пише CSV). Рішення про злиття
ухвалює людина: схожість написання — підказка, а не доказ. «Глибина» й «Глибина ніші» —
схожі рядки й РІЗНІ характеристики.

Приклади:
    python manage.py audit_attributes                      # характеристики, топ-30
    python manage.py audit_attributes --values             # значення всередині характеристик
    python manage.py audit_attributes --csv /tmp/dups.csv  # для таблиці замовникові
"""

from __future__ import annotations

import csv
import re
import unicodedata
from collections import defaultdict
from collections.abc import Iterable
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from django.core.management.base import BaseCommand
from django.db.models import Count

from catalog.models import Attribute, AttributeOption, ProductAttributeValue

# Слова-паразити: самі по собі нічого не розрізняють, але ламають зіставлення
# («Тип керування» vs «Керування» — та сама характеристика).
STOPWORDS = {
    "тип",
    "вид",
    "наявність",
    "наличие",
    "функція",
    "функция",
    "режим",
    "можливість",
    "для",
    "система",
}

# Порог схожості нормалізованих рядків. 0.82 підібрано на реальних даних: нижче
# починають злипатись «Розміри» й «Розміщення», вище — розʼїжджаються «Габарити (ВхШхГ)»
# і «Габарити ВхШхГ».
SIMILARITY = 0.82


def normalize(raw: str | None) -> str:
    """Рядок → канонічна форма для порівняння.

    Прибирає регістр, дужкові уточнення, пунктуацію й розкладку: `×` і латинська `x`
    в габаритах означають те саме, що й кирилична `х`, але це три різні символи.
    """
    text = unicodedata.normalize("NFKC", raw or "").lower()
    text = text.replace("ё", "е").replace("×", "х").replace("x", "х")
    text = re.sub(r"\(.*?\)", " ", text)  # «Вага (без упаковки)» → «Вага»
    text = re.sub(r"[^a-zа-яіїєґ0-9]+", " ", text)
    words = [w for w in text.split() if w not in STOPWORDS and len(w) > 2]
    return " ".join(sorted(set(words)))


def _same_thing(left: str, right: str) -> bool:
    """Чи це дві форми ОДНОГО й того самого, а не ціле й частина.

    ⚠️ Самої лише схожості рядків МАЛО. «Енергоспоживання» і «Клас енергоспоживання»
    збігаються на 0.85 — і це РІЗНІ речі: кіловати проти літери A++. Те саме з
    «Глибина» / «Глибина ніші». Тому додаткова умова: однакова кількість слів.
    Тоді зіставляються лише різні НАПИСАННЯ («…споживання» / …«ефективності»),
    а уточнене поняття лишається окремим.
    """
    if len(left.split()) != len(right.split()):
        return False
    return SequenceMatcher(None, left, right).ratio() >= SIMILARITY


def cluster(items: list[dict[str, Any]], key: str) -> list[list[dict[str, Any]]]:
    """Групує схожі записи.

    Два проходи: спершу точний збіг нормалізованої форми (дешево й ловить більшість),
    потім злиття груп, чиї представники схожі за SequenceMatcher — це добирає пари
    на кшталт «Клас енергоспоживання» / «Клас енергоефективності».
    """
    exact: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in items:
        exact[normalize(item[key])].append(item)

    groups: list[tuple[str, list[dict[str, Any]]]] = [(k, v) for k, v in exact.items() if k]

    merged: list[tuple[str, list[dict[str, Any]]]] = []
    for form, group in sorted(groups, key=lambda g: -len(g[1])):
        for index, (other_form, other_group) in enumerate(merged):
            if _same_thing(form, other_form):
                merged[index] = (other_form, other_group + group)
                break
        else:
            merged.append((form, group))

    return [group for _, group in merged if len(group) > 1]


class Command(BaseCommand):
    help = "Показує дублі характеристик і їхніх значень. Нічого не змінює."

    def add_arguments(self, parser: Any) -> None:
        parser.add_argument(
            "--values",
            action="store_true",
            help="Дублі ЗНАЧЕНЬ усередині характеристики, а не самих характеристик.",
        )
        parser.add_argument("--limit", type=int, default=30, help="Скільки кластерів друкувати.")
        parser.add_argument("--csv", type=str, default="", help="Куди записати повний список.")

    def handle(self, *args: Any, **options: Any) -> None:
        self._summary()

        if options["values"]:
            rows = self._value_clusters()
            header = ["характеристика", "кластер", "значення", "товарів", "синоніми", "id"]
        else:
            rows = self._attribute_clusters()
            header = ["кластер", "характеристика", "код", "тип", "фільтрується", "значень", "id"]

        self._print(rows, limit=options["limit"])

        if options["csv"]:
            path = Path(options["csv"])
            with path.open("w", newline="", encoding="utf-8") as fh:
                writer = csv.writer(fh)
                writer.writerow(header)
                writer.writerows(rows)
            self.stdout.write(self.style.SUCCESS(f"\nCSV: {path} ({len(rows)} рядків)"))

    # ── Зведення ────────────────────────────────────────────────────────────

    def _summary(self) -> None:
        total = Attribute.objects.count()
        filterable = Attribute.objects.filter(is_filterable=True).count()
        by_type = dict(
            Attribute.objects.values_list("value_type").annotate(n=Count("id")).order_by()
        )
        with_option = ProductAttributeValue.objects.filter(option__isnull=False).count()
        values_total = ProductAttributeValue.objects.count()

        self.stdout.write("СТАН ХАРАКТЕРИСТИК")
        self.stdout.write(f"  характеристик:            {total}")
        self.stdout.write(f"  з них фільтруються:       {filterable}")
        self.stdout.write(f"  типу «варіанти» (option): {by_type.get('option', 0)}")
        self.stdout.write(f"  значень усього:           {values_total}")
        self.stdout.write(
            f"  з них привʼязані до варіанта (тобто можуть стати фільтром): {with_option}"
        )
        self.stdout.write("")

    # ── Кластери ────────────────────────────────────────────────────────────

    def _attribute_clusters(self) -> list[list[Any]]:
        items = list(
            Attribute.objects.annotate(n=Count("values")).values(
                "id", "name", "code", "value_type", "is_filterable", "n"
            )
        )

        rows: list[list[Any]] = []
        clusters = sorted(cluster(items, "name"), key=lambda g: -sum(i["n"] for i in g))

        for number, group in enumerate(clusters, start=1):
            for item in sorted(group, key=lambda i: -i["n"]):
                rows.append(
                    [
                        number,
                        item["name"],
                        item["code"],
                        item["value_type"],
                        "так" if item["is_filterable"] else "ні",
                        item["n"],
                        item["id"],
                    ]
                )
        return rows

    def _value_clusters(self) -> list[list[Any]]:
        options = list(
            AttributeOption.objects.annotate(n=Count("values")).values(
                "id", "value", "aliases", "n", "attribute__name", "attribute_id"
            )
        )

        by_attribute: dict[int, list[dict[str, Any]]] = defaultdict(list)
        for option in options:
            by_attribute[option["attribute_id"]].append(option)

        rows: list[list[Any]] = []
        number = 0
        for group in by_attribute.values():
            for found in sorted(cluster(group, "value"), key=lambda g: -sum(i["n"] for i in g)):
                number += 1
                for item in sorted(found, key=lambda i: -i["n"]):
                    rows.append(
                        [
                            item["attribute__name"],
                            number,
                            item["value"],
                            item["n"],
                            ", ".join(item["aliases"]),
                            item["id"],
                        ]
                    )
        return rows

    # ── Вивід ───────────────────────────────────────────────────────────────

    def _print(self, rows: Iterable[list[Any]], *, limit: int) -> None:
        shown: set[Any] = set()
        for row in rows:
            marker = row[0] if isinstance(row[0], int) else row[1]
            if marker not in shown:
                if len(shown) >= limit:
                    break
                shown.add(marker)
                self.stdout.write("")
            self.stdout.write("  " + "  ".join(str(cell)[:46] for cell in row))
