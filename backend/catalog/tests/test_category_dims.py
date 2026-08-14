"""Дефолти габаритів по категоріях: сид заповнює порожнє й не чіпає ручне.

Передісторія (14.08.2026). З 678 товарів повний комплект `package_*` мали 6, а дефолти
категорій не були заповнені в жодній із 70 — тобто в Нову Пошту на КОЖЕН товар, від
чайника до холодильника, їхала та сама коробка 40×40×40 / 5 кг з глобальних налаштувань.
Заміряно живим API (Ужгород→Київ, товар за 8 509 грн): 242,55 грн замість 1 382,55 грн
на реальних габаритах холодильника — недобір ~1 100 грн з кожної великої техніки.

Тут перевіряється рівно те, що зробить сид небезпечним, якщо зламається:
  1. порожні поля заповнюються, і саме тим, що написано в словнику;
  2. 🔴 виставлене руками в адмінці НЕ перетирається (інакше сид з'їдав би роботу
     менеджера при кожному деплої) — і поля розглядаються поштучно;
  3. невідомий external_id не валить прогін (категорію могли прибрати з таблиці);
  4. кожен запис словника має всі чотири виміри додатними — нуль або мінус у будь-якому
     означає нульовий об'єм, тобто мовчазне повернення до недобору;
  5. після сиду розрахунок доставки бере габарити КАТЕГОРІЇ, а не глобальні.
"""

from __future__ import annotations

from decimal import Decimal

import pytest

from catalog.models import Category
from catalog.services.category_dims import DEFAULT_DIMS, fill_category_dims

pytestmark = pytest.mark.django_db

#: Пральні машини — у словнику це якір із реального товару (Bosch WGG14202UA).
WASHERS = "5616217"


@pytest.fixture
def washers() -> Category:
    return Category.objects.create(
        external_id=WASHERS,
        name="Пральні машини",
        slug="pralni-mashyny",
        path=WASHERS,
        depth=0,
    )


def test_fills_empty_dims_with_the_table_values(washers):
    stats = fill_category_dims(Category)

    washers.refresh_from_db()
    assert washers.default_weight_kg == Decimal("72.500")
    assert washers.default_height_cm == Decimal("89.0")
    assert washers.default_width_cm == Decimal("63.0")
    assert washers.default_depth_cm == Decimal("66.0")
    assert stats["filled"] == 1
    # Решти категорій у цій базі немає — і це не помилка, а нормальний стан свіжої бази.
    assert stats["missing"] == len(DEFAULT_DIMS) - 1


def test_manual_values_survive_the_seed(washers):
    """🔴 Головна гарантія: менеджер заміряв коробку — сид на неї не наступає."""
    washers.default_weight_kg = Decimal("81")
    washers.save()

    fill_category_dims(Category)

    washers.refresh_from_db()
    assert washers.default_weight_kg == Decimal("81.000"), "сид перетер ручне значення"
    # …але порожні виміри поруч усе одно доллято: поля розглядаються окремо.
    assert washers.default_height_cm == Decimal("89.0")


def test_overwrite_is_explicit(washers):
    washers.default_weight_kg = Decimal("81")
    washers.save()

    fill_category_dims(Category, overwrite=True)

    washers.refresh_from_db()
    assert washers.default_weight_kg == Decimal("72.500")


def test_unknown_category_is_skipped_not_an_error(washers):
    """Категорію прибрали з таблиці Артура — сид мусить доїхати до кінця."""
    stats = fill_category_dims(Category)

    assert stats["filled"] == 1
    assert stats["missing"] > 0  # усі інші записи словника — просто пропущені


@pytest.mark.parametrize("external_id", sorted(DEFAULT_DIMS))
def test_every_entry_has_four_positive_dimensions(external_id):
    """Нуль у будь-якому вимірі = нульовий об'єм = тихе повернення до недобору."""
    values = [Decimal(v) for v in DEFAULT_DIMS[external_id]]

    assert len(values) == 4
    assert all(v > 0 for v in values), external_id


def test_what_goes_to_np_changes_after_the_seed(washers):
    """Сенс усієї затії — не «поле в адмінці заповнилось», а «в НП поїхав інший об'єм».

    Пральна машина без власних габаритів рахувалась як коробка 40×40×40 / 5 кг: платна
    вага 16 кг замість 92,5. Саме ця різниця й коштувала магазину грошей на кожному
    замовленні великої техніки.
    """
    from catalog.models import Product
    from delivery.models import DimsSource
    from delivery.services.dims import effective_dims

    washer = Product.objects.create(
        sku="WM-1",
        name="Пральна машина без габаритів",
        slug="washer-no-dims",
        category=washers,
        base_price=Decimal("20000"),
        price=Decimal("20000"),
    )

    before = effective_dims(washer)
    assert before.source == DimsSource.DEFAULT
    assert before.chargeable_weight_kg == Decimal("16.000")  # 0.064 м³ × 250

    fill_category_dims(Category)
    washer.refresh_from_db()

    after = effective_dims(washer)
    assert after.source == DimsSource.CATEGORY
    assert after.chargeable_weight_kg == Decimal("92.515")  # 0.37006 м³ × 250 > 72,5 кг ваги
    assert after.chargeable_weight_kg > before.chargeable_weight_kg
