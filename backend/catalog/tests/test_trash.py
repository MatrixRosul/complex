"""Корзина: викинутий товар зникає З УСІХ публічних поверхонь, і повертається як був.

⚠️ ЧОМУ ТЕСТІВ ТУТ БАГАТО І ВОНИ ОДНОМАНІТНІ. `Product` читається не з одного місця:
   крім лійок (`listing.product_base_qs`, `cards.product_list_qs/product_detail_qs`) є з десяток
   самостійних queryset'ів — лічильники дерева категорій, плитка категорії, супутні товари,
   перемикач варіантів, свотчі, кошик, пошук, фід Hotline, розрахунок доставки, чекаут.
   Кожен з них — окремий шлях, яким видалений товар може «просочитись» назад на сайт, і
   жоден не покривається сусіднім. Тому тут перевіряється саме ПОВЕРХНЯ, а не поле в моделі.

⚠️ Ці тести — не про «фільтр працює», а про те, що НОВИЙ шлях читання не забудуть закрити.
   Якщо колись з'явиться ще один queryset повз лійку, впаде рівно один з цих тестів.
"""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any

import pytest
from django.contrib.auth import get_user_model
from django.test import Client
from django.urls import path
from ninja import NinjaAPI

from catalog.api import router as catalog_router
from catalog.enums import Availability
from catalog.models import Category, Product, RelatedGroup, RelatedGroupItem
from catalog.services import tree
from catalog.services.cache import invalidate_catalog_cache
from catalog.services.search import search_products
from catalog.services.trash import move_to_trash, purge, restore, still_in_price_sheet

pytestmark = pytest.mark.django_db

_api = NinjaAPI(urls_namespace="catalog-trash-tests")
_api.add_router("", catalog_router)
urlpatterns = [path("api/", _api.urls)]


@pytest.fixture(autouse=True)
def _clean_cache() -> Any:
    """Дерево категорій кешується на годину — інакше тест бачив би стан попереднього."""
    invalidate_catalog_cache()
    yield
    invalidate_catalog_cache()


@pytest.fixture
def api(settings) -> Client:
    settings.ROOT_URLCONF = __name__
    settings.MIDDLEWARE = [m for m in settings.MIDDLEWARE if "debug_toolbar" not in m]
    return Client()


@pytest.fixture
def category() -> Category:
    cat = Category(external_id="5609731", name="Холодильники", slug="kholodylnyky")
    cat.name_uk, cat.slug_uk = "Холодильники", "kholodylnyky"
    cat.save()
    return cat


def _product(category: Category, sku: str, *, name: str = "Холодильник Gorenje") -> Product:
    product = Product(
        sku=sku,
        name=f"{name} {sku}",
        slug=f"fridge-{sku.lower()}",
        category=category,
        base_price=Decimal("10000"),
        price=Decimal("10000"),
        availability=Availability.IN_STOCK,
        main_image_url="https://cdn.example.com/p.webp",
        hotline_enabled=True,
    )
    product.name_uk, product.slug_uk = product.name, product.slug
    product.save()
    return product


@pytest.fixture
def pair(category: Category) -> tuple[Product, Product]:
    """Два товари: один викинемо, другий — контроль, що не зникло зайве."""
    kept = _product(category, "KEEP")
    doomed = _product(category, "GONE")
    move_to_trash(Product.objects.filter(pk=doomed.pk))
    doomed.refresh_from_db()
    return kept, doomed


# ---------------------------------------------------------------------------
# Публічні поверхні
# ---------------------------------------------------------------------------


def test_gone_from_catalog_listing(api: Client, pair: tuple[Product, Product]) -> None:
    kept, _ = pair

    payload = json.loads(api.get("/api/catalog/products?lang=uk").content)

    assert [item["sku"] for item in payload["items"]] == [kept.sku]
    assert payload["total"] == 1


def test_detail_returns_404(api: Client, pair: tuple[Product, Product]) -> None:
    _, doomed = pair

    assert api.get(f"/api/products/{doomed.pk}?lang=uk").status_code == 404


def test_gone_from_search(pair: tuple[Product, Product]) -> None:
    kept, doomed = pair

    found = list(search_products("Холодильник", "uk"))

    assert doomed not in found
    assert kept in found


def test_gone_from_category_counters_and_tile(pair: tuple[Product, Product]) -> None:
    """Лічильник і плитка беруться окремими запитами повз лійку — і кешуються на годину."""
    nodes = tree.build_category_tree("uk")

    assert [node["products_count"] for node in nodes] == [1]


def test_gone_from_cart(api: Client, pair: tuple[Product, Product]) -> None:
    """Товар у кошику покупця, який щойно викинули, має стати «недоступним», а не зникнути тихо."""
    kept, doomed = pair

    payload = json.loads(
        api.get(f"/api/catalog/products/bulk?lang=uk&ids={kept.pk},{doomed.pk}").content
    )

    assert [item["sku"] for item in payload["items"]] == [kept.sku]
    assert payload["unavailable_items"] == [doomed.pk]


def test_gone_from_related_of_a_live_product(api: Client, pair: tuple[Product, Product]) -> None:
    """Супутні читаються через RelatedGroupItem, а не через лійку — окремий шлях."""
    kept, doomed = pair
    group = RelatedGroup.objects.create(name="Разом дешевше")
    RelatedGroupItem.objects.create(group=group, product=kept)
    RelatedGroupItem.objects.create(group=group, product=doomed)

    payload = json.loads(api.get(f"/api/products/{kept.pk}/related?lang=uk").content)

    assert payload == []


def test_gone_from_hotline_feed(pair: tuple[Product, Product]) -> None:
    """Фід іде НАЗОВНІ — битий лінк там дорожчий за будь-який на власному сайті."""
    from feeds.generator import feed_queryset

    kept, _doomed = pair

    assert list(feed_queryset().values_list("sku", flat=True)) == [kept.sku]


# ---------------------------------------------------------------------------
# Викидання і повернення
# ---------------------------------------------------------------------------


def test_trashing_does_not_touch_visibility_flag(category: Category) -> None:
    """`is_active` не чіпаємо — інакше відновлення не знало б, як було до викидання."""
    hidden = _product(category, "HIDDEN")
    Product.objects.filter(pk=hidden.pk).update(is_active=False)

    move_to_trash(Product.objects.filter(pk=hidden.pk))
    restore(Product.objects.filter(pk=hidden.pk))

    hidden.refresh_from_db()
    assert hidden.is_deleted is False
    assert hidden.is_active is False, "прихований товар не має сам виставитись на вітрину"


def test_restore_brings_the_product_back(api: Client, pair: tuple[Product, Product]) -> None:
    _, doomed = pair

    restore(Product.objects.filter(pk=doomed.pk))

    payload = json.loads(api.get("/api/catalog/products?lang=uk").content)
    assert doomed.sku in [item["sku"] for item in payload["items"]]


def test_trashing_records_who_and_when(category: Category) -> None:
    user = get_user_model().objects.create_user(username="manager", password="x")  # noqa: S106
    product = _product(category, "AUDIT")

    move_to_trash(Product.objects.filter(pk=product.pk), user)

    product.refresh_from_db()
    assert product.deleted_by == user
    assert product.deleted_at is not None


def test_related_data_survives_trashing(category: Category) -> None:
    """Сенс м'якого видалення: дані цілі. Інакше «відновити» повертало б порожню картку."""
    from catalog.models import ProductImage

    product = _product(category, "DATA")
    ProductImage.objects.create(product=product, source_url="https://cdn.example.com/a.webp")

    move_to_trash(Product.objects.filter(pk=product.pk))

    assert ProductImage.objects.filter(product=product).count() == 1


# ---------------------------------------------------------------------------
# Видалення назавжди
# ---------------------------------------------------------------------------


def test_purge_really_deletes(category: Category) -> None:
    product = _product(category, "PURGE")

    purge(Product.objects.filter(pk=product.pk))

    assert not Product.objects.filter(pk=product.pk).exists()


def test_still_in_price_sheet_warns_about_resurrection(category: Category) -> None:
    """🔴 Головне попередження корзини.

    Синк проєктує прайси на каталог ПО АРТИКУЛУ. Поки рядок з цим sku лежить у таблиці
    постачальника, фізичне видалення нічого не дає: наступний прогін створить картку заново,
    порожню. Адмінка мусить сказати це ДО того, як менеджер натисне «Видалити назавжди».
    """
    from sync.models import PriceSource, SupplierOffer

    product = _product(category, "BACK")
    source = PriceSource.objects.create(code="s1", name="Постачальник", is_active=True)
    offer = SupplierOffer.objects.create(
        price_source=source, sku=product.sku, name=product.name, base_price=Decimal("100")
    )

    assert still_in_price_sheet(Product.objects.filter(pk=product.pk)) == 1

    SupplierOffer.objects.filter(pk=offer.pk).update(is_active=False)
    assert still_in_price_sheet(Product.objects.filter(pk=product.pk)) == 0
