"""Що саме доїжджає з адмінки на картку: переклади, галочки, габарити — і коли скидається кеш."""

from __future__ import annotations

from decimal import Decimal
from unittest.mock import patch

import pytest
from django.db import transaction

from catalog.enums import Availability, ProductSource
from catalog.models import (
    Attribute,
    AttributeGroup,
    Category,
    Product,
    ProductAttributeValue,
)
from catalog.services import cache, listing, tree
from catalog.services.cards import compare_products, grouped_specs
from sync.services import rebuild_denorm
from sync.tasks import rebuild_dirty_products

pytestmark = pytest.mark.django_db


@pytest.fixture
def category() -> Category:
    return Category.objects.create(external_id="77", name="Поверхні", slug="poverkhni", path="77")


@pytest.fixture
def product(category: Category) -> Product:
    return Product.objects.create(
        sku="P1",
        name="Поверхня",
        slug="p1",
        category=category,
        base_price=Decimal("100"),
        price=Decimal("100"),
    )


@pytest.fixture
def group() -> AttributeGroup:
    return AttributeGroup.objects.create(
        code="g1", name_uk="Основні характеристики", name_ru="Основные характеристики"
    )


def _attr(group: AttributeGroup, code: str, **kw) -> Attribute:
    kw.setdefault("value_type", "string")
    return Attribute.objects.create(
        code=code, group=group, name_uk=code, name_ru=f"{code}-ru", **kw
    )


def _rebuild(product: Product) -> Product:
    rebuild_denorm([product.pk])
    product.refresh_from_db()
    return product


def test_russian_card_has_russian_group_and_text(product, group) -> None:
    """Заголовок групи на RU-сторінці лишався українським, як і переклад текстового значення."""
    pav = ProductAttributeValue(product=product, attribute=_attr(group, "note"))
    pav.value_string_uk, pav.value_string_ru = "ліворуч", "слева"
    pav.save()
    _rebuild(product)

    [ru] = grouped_specs(product, "ru")
    assert ru["group"] == "Основные характеристики"
    assert ru["rows"][0]["value"] == "слева"
    [uk] = grouped_specs(product, "uk")
    assert uk["group"] == "Основні характеристики"
    assert uk["rows"][0]["value"] == "ліворуч"


def test_visibility_checkboxes_are_respected(product, group) -> None:
    """«У картці» і «У порівнянні» — дві незалежні галочки, і обидві були мертві."""
    for code, flags in (
        ("only_cmp", {"show_in_card": False}),
        ("only_card", {"is_comparable": False}),
    ):
        attr = _attr(group, code, **flags)
        ProductAttributeValue.objects.create(product=product, attribute=attr, value_string="x")
    _rebuild(product)

    card = [r["code"] for g in grouped_specs(product, "uk") for r in g["rows"]]
    compare = [r["code"] for g in compare_products([product.pk], "uk")["groups"] for r in g["rows"]]
    assert card == ["only_card"]
    assert compare == ["only_cmp"]


def _package_specs(product: Product, group: AttributeGroup) -> None:
    dims = _attr(group, "pkg", role=Attribute.Role.PACKAGE_DIMS)
    weight = _attr(group, "pkg_w", role=Attribute.Role.PACKAGE_WEIGHT, value_type="number")
    ProductAttributeValue.objects.create(
        product=product, attribute=dims, value_string="10.5 × 71.5 × 64"
    )
    ProductAttributeValue.objects.create(
        product=product, attribute=weight, value_number=Decimal("8.2")
    )


def test_package_specs_reach_delivery_fields(product, group) -> None:
    _package_specs(product, group)
    _rebuild(product)
    assert (product.package_height_cm, product.package_width_cm, product.package_depth_cm) == (
        Decimal("10.5"),
        Decimal("71.5"),
        Decimal("64"),
    )
    assert product.package_weight_kg == Decimal("8.2")


def test_manual_package_dims_win_over_specs(product, group) -> None:
    Product.objects.filter(pk=product.pk).update(
        package_weight_kg=Decimal("9"), package_dims_source=ProductSource.MANUAL
    )
    _package_specs(product, group)
    _rebuild(product)
    assert product.package_weight_kg == Decimal("9")
    assert product.package_height_cm is None


def test_rebuild_leaves_product_clean_for_heal(product) -> None:
    """denorm_at < updated_at означає «застарів»: після перебудови такого бути не може."""
    _rebuild(product)
    assert product.denorm_at >= product.updated_at


def test_rebuild_dirty_products_survives_a_broken_one(product, category, monkeypatch) -> None:
    other = Product.objects.create(
        sku="P2", name="Інша", slug="p2", category=category, base_price=1, price=1
    )
    Product.objects.update(denorm_dirty=True)

    def flaky(ids, **kw):
        if ids == [product.pk]:
            raise ValueError("зіпсовані дані")
        return rebuild_denorm(ids, **kw)

    monkeypatch.setattr("sync.tasks.rebuild_denorm", flaky)
    rebuild_dirty_products()  # не кидає і не зациклюється

    other.refresh_from_db()
    assert other.denorm_dirty is False


# --- кеш сайту ---------------------------------------------------------------


def test_product_rebuild_revalidates_its_page(
    product, settings, django_capture_on_commit_callbacks
) -> None:
    """🔴 Через відсутність саме цього переклад з'являвся на сайті за 1–3 години."""
    settings.NEXT_REVALIDATE_URL = "http://front/api/revalidate"
    with (
        patch.object(cache, "revalidate_frontend") as send,
        django_capture_on_commit_callbacks(execute=True),
    ):
        rebuild_denorm([product.pk])
    sent = {tag for call in send.call_args_list for tag in call.args[0]}
    assert {f"product:{product.pk}:uk", f"product:{product.pk}:ru", "catalog:ru"} <= sent


def test_mass_rebuild_uses_one_tag_for_all_pages(
    settings, django_capture_on_commit_callbacks
) -> None:
    settings.NEXT_REVALIDATE_URL = "http://front/api/revalidate"
    with (
        patch.object(cache, "revalidate_frontend") as send,
        django_capture_on_commit_callbacks(execute=True),
    ):
        cache.revalidate_products(range(1, 500))
    send.assert_called_once()
    assert "products:ru" in send.call_args.args[0]
    assert len(send.call_args.args[0]) == 4


def test_revalidate_waits_for_commit_and_goes_once(
    settings, django_capture_on_commit_callbacks
) -> None:
    """До коміту Next перечитав би СТАРІ дані й закешував їх ще на пів години."""
    settings.NEXT_REVALIDATE_URL = "http://front/api/revalidate"
    with (
        patch.object(cache, "revalidate_frontend") as send,
        django_capture_on_commit_callbacks(execute=True),
    ):
        with transaction.atomic():
            cache.schedule_revalidate(["a"])
            cache.schedule_revalidate(["b"])
        send.assert_not_called()
    send.assert_called_once_with(["a", "b"])


# --- наявність ----------------------------------------------------------------


def test_out_of_stock_leaves_catalog_but_can_be_asked_for(product, category) -> None:
    Product.objects.filter(pk=product.pk).update(availability=Availability.OUT_OF_STOCK)
    rebuild_denorm([product.pk])

    assert listing.list_catalog(listing.CatalogFilters(category=category))["total"] == 0
    assert tree._direct_counts() == {}
    asked = listing.CatalogFilters(category=category, selected={"avail": ["out_of_stock"]})
    assert listing.list_catalog(asked)["total"] == 1


def test_approved_translation_refreshes_product_page(
    product, settings, django_capture_on_commit_callbacks
) -> None:
    """Другий шлях перекладу на сайт — «Схвалити» в черзі, а не форма товару."""
    from django.contrib.contenttypes.models import ContentType

    from translation.models import TranslationEntry

    settings.NEXT_REVALIDATE_URL = "http://front/api/revalidate"
    settings.CELERY_TASK_ALWAYS_EAGER = True
    entry = TranslationEntry.objects.create(
        content_type=ContentType.objects.get_for_model(Product),
        object_id=product.pk,
        field="name",
        source_lang="uk",
        target_lang="ru",
        source_text="Поверхня",
        target_text="Поверхность",
    )
    with (
        patch("core.background.dispatch", lambda task, **kw: task()),
        patch.object(cache, "revalidate_frontend") as send,
        django_capture_on_commit_callbacks(execute=True),
    ):
        entry.approve()

    product.refresh_from_db()
    assert product.name_ru == "Поверхность"
    sent = {tag for call in send.call_args_list for tag in call.args[0]}
    assert f"product:{product.pk}:ru" in sent
