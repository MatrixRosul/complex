"""Самовивіз доїжджає до API — і в сітку, і в детальну картку (Сайт §5).

⚠️ ЧОМУ ЦЕ ОКРЕМИЙ ТЕСТ, ХОЧА ПРОЄКЦІЮ ВЖЕ ПОКРИТО В sync. `pickup_available` у схемі має
   дефолт `False`. Це означає, що варто комусь забути покласти поле у відповідь — ninja
   мовчки віддасть `false`, фронт мовчки не намалює бейдж, тестів це не зачепить, а
   замовник побачить «поставив галочку в адмінці, на сайті нічого». Рівно та хвороба, з
   якою тут уже боролись двічі (мертві `sort_order` і `Attribute.categories`).
   Тому перевіряємо не поле в моделі, а САМЕ ТЕ, ЩО ВІДДАЄ HTTP.

   Детальна картка будується з `_list_item` (api._detail), тож обидві точки ламаються
   однією необережною правкою — перевіряємо обидві.
"""

from __future__ import annotations

import json
from decimal import Decimal

import pytest
from django.test import Client
from django.urls import path
from ninja import NinjaAPI

from catalog.api import router as catalog_router
from catalog.enums import Availability
from catalog.models import Category, Product

pytestmark = pytest.mark.django_db

_api = NinjaAPI(urls_namespace="catalog-pickup-tests")
_api.add_router("", catalog_router)
urlpatterns = [path("api/", _api.urls)]


@pytest.fixture
def api(settings) -> Client:
    settings.ROOT_URLCONF = __name__
    settings.MIDDLEWARE = [m for m in settings.MIDDLEWARE if "debug_toolbar" not in m]
    return Client()


def _product(*, sku: str, pickup: bool) -> Product:
    category, _ = Category.objects.get_or_create(
        external_id="5609731", defaults={"name": "Холодильники", "slug": "kholodylnyky"}
    )
    if not category.name_uk:
        category.name_uk, category.slug_uk = "Холодильники", "kholodylnyky"
        category.save()

    product = Product(
        sku=sku,
        name=f"Холодильник {sku}",
        slug=f"fridge-{sku.lower()}",
        category=category,
        base_price=Decimal("10000"),
        price=Decimal("10000"),
        availability=Availability.IN_STOCK,
        pickup_available=pickup,
        main_image_url="https://cdn.example.com/p.webp",
    )
    product.name_uk, product.slug_uk = product.name, product.slug
    product.save()
    return product


def test_detail_reports_pickup(api: Client) -> None:
    product = _product(sku="P1", pickup=True)

    payload = json.loads(api.get(f"/api/products/{product.pk}?lang=uk").content)

    assert payload["pickup_available"] is True


def test_detail_reports_absence_of_pickup(api: Client) -> None:
    """Дзеркальний випадок: без нього тест проходив би й на захардкодженому true."""
    product = _product(sku="P2", pickup=False)

    payload = json.loads(api.get(f"/api/products/{product.pk}?lang=uk").content)

    assert payload["pickup_available"] is False


def test_catalog_grid_reports_pickup(api: Client) -> None:
    """Сітка рендерить ту саму ProductCard — поле потрібне й тут, інакше бейдж є лише
    в картці товару, а в каталозі й у бажаннях зникає."""
    _product(sku="P3", pickup=True)

    payload = json.loads(api.get("/api/catalog/products?lang=uk").content)

    assert [item["pickup_available"] for item in payload["items"]] == [True]
