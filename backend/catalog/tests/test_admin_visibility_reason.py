"""«Чому товар не на сайті» мусить називати СПРАВЖНЮ причину.

Товар без категорії адмінка називала «Схований вручну», і менеджер шукав, хто його сховав.
"""

from __future__ import annotations

import pytest
from django.contrib import admin

from catalog.admin import ProductAdmin
from catalog.models import Availability, Category, Product


def _reason(**kwargs) -> tuple[str, str]:
    service = kwargs.pop("service", False)
    product = Product(
        pk=1,
        sku="2500412",
        name="Холодильник",
        category=Category(name="К", is_service=service),
        **{"is_active": True, "availability": Availability.IN_STOCK} | kwargs,
    )
    model_admin = ProductAdmin(Product, admin.site)
    return str(model_admin.visibility_reason(product)), str(model_admin.data_state_badge(product))


def test_missing_category_is_not_called_manual() -> None:
    reason, badge = _reason(service=True, is_active=False)
    assert "немає категорії" in reason and "вручну" not in reason
    assert "Без категорії" in badge and "повний" not in badge


def test_unknown_category_code_is_named() -> None:
    reason, _ = _reason(service=True, is_active=False, source_category_ext_id="777")
    assert "777" in reason


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        ({"is_active": False}, "Схований вручну"),
        ({"availability": Availability.OUT_OF_STOCK}, "Немає в наявності"),
        ({}, "Показується на сайті"),
    ],
)
def test_other_reasons(kwargs: dict, expected: str) -> None:
    assert expected in _reason(**kwargs)[0]
