"""Прогін прайсу сам підтягує дерево категорій і переносить країну в картку товару.

Обидва кроки — з листування з замовником 17.12.2026:
  * він дописав нові категорії в лист «Категорії» і поставив їхні коди товарам, а сайт
    їх не бачив, доки хтось не запустить `manage.py sync_categories` руками;
  * країну виробництва він вписує в прайс із шильдика, а в картці товару (блок
    «Характеристики») її не було — колонка прайсу йшла лише в порівняння і фільтр.
"""

from __future__ import annotations

import pytest

from catalog.models import Attribute, AttributeOption, Category, Product, ProductAttributeValue
from sync.models import SyncRun
from sync.services import COUNTRY_ATTR_CODE
from sync.tests.conftest import SPEC_SPREADSHEET, SPREADSHEET, MemorySheetsClient, price_grid
from sync.tests.test_sync import SPEC_HEADERS, WORK_HEADERS, full_row, make_client, sync

pytestmark = pytest.mark.django_db


@pytest.fixture
def country_attr(catalog_refs):
    attr = Attribute(
        code=COUNTRY_ATTR_CODE,
        group=catalog_refs["group"],
        value_type=Attribute.ValueType.OPTION,
    )
    attr.name_uk = "Країна виробництва"
    attr.save()
    opt = AttributeOption(attribute=attr, slug="kytai")
    opt.value_uk = "Китай"
    opt.save()
    return attr


def card_country(sku: str) -> list[str]:
    return [
        v.option.value_uk
        for v in ProductAttributeValue.objects.filter(
            product__sku=sku, attribute__code=COUNTRY_ATTR_CODE
        ).select_related("option")
    ]


def test_country_from_price_lands_in_the_card(source, site_settings, country_attr):
    run = sync(
        source,
        make_client(
            uah=[full_row(name="X", price="100,00", cat="c5609731", country="Польща", sku="A1")]
        ),
    )
    assert run.status == SyncRun.Status.SUCCESS
    assert card_country("A1") == ["Польща"]
    # варіанта «Польща» не було в довіднику — його створено, а не підмінено схожим
    assert country_attr.options.filter(value_uk="Польща").count() == 1


def test_price_country_beats_the_one_found_online(source, site_settings, country_attr):
    """Значення з шильдика (прайс) перемагає знайдене в інтернеті."""
    client = make_client(uah=[full_row(name="X", price="100,00", cat="c5609731", sku="A1")])
    sync(source, client)
    product = Product.objects.get(sku="A1")
    ProductAttributeValue.objects.create(
        product=product, attribute=country_attr, option=country_attr.options.get(value_uk="Китай")
    )

    sync(
        source,
        make_client(
            uah=[full_row(name="X", price="100,00", cat="c5609731", country="Словенія", sku="A1")]
        ),
    )
    assert card_country("A1") == ["Словенія"]


def test_empty_price_country_erases_nothing(source, site_settings, country_attr):
    sync(source, make_client(uah=[full_row(name="X", price="100,00", cat="c5609731", sku="A1")]))
    product = Product.objects.get(sku="A1")
    ProductAttributeValue.objects.create(
        product=product, attribute=country_attr, option=country_attr.options.get(value_uk="Китай")
    )

    sync(source, make_client(uah=[full_row(name="X", price="100,00", cat="c5609731", sku="A1")]))
    assert card_country("A1") == ["Китай"]


def test_repeat_run_does_not_rewrite_the_same_country(source, site_settings, country_attr):
    client = make_client(
        uah=[full_row(name="X", price="100,00", cat="c5609731", country="Польща", sku="A1")]
    )
    sync(source, client)
    first = ProductAttributeValue.objects.get(product__sku="A1", attribute=country_attr)
    sync(source, client)
    again = ProductAttributeValue.objects.get(product__sku="A1", attribute=country_attr)
    assert again.pk == first.pk


def test_new_category_from_sheet_is_picked_up_by_the_price_run(source, site_settings, catalog_refs):
    """Замовник дописав категорію в лист «Категорії» і поставив її код товару — один прогін."""
    client = MemorySheetsClient(
        {
            (SPREADSHEET, "UAH"): price_grid(
                [full_row(name="Генератор Y", price="100,00", cat="c112730886", sku="G1")],
                headers=WORK_HEADERS,
            ),
            (SPREADSHEET, "USD"): price_grid([], headers=WORK_HEADERS),
            (SPEC_SPREADSHEET, "Основна"): [SPEC_HEADERS],
            (SPEC_SPREADSHEET, "Категорії"): [
                ["id", "level_1", "level_2", "level_3"],
                ["c112730885", "Генератори та автономне живлення", "", ""],
                ["c112730886", "Генератори та автономне живлення", "Генератори", ""],
            ],
        }
    )
    run = sync(source, client)

    assert run.status == SyncRun.Status.SUCCESS
    product = Product.objects.get(sku="G1")
    assert product.category.external_id == "112730886"
    assert product.category.parent.name == "Генератори та автономне живлення"
    assert product.is_active is True


def test_missing_categories_tab_does_not_break_the_price(source, site_settings, catalog_refs):
    run = sync(
        source,
        make_client(uah=[full_row(name="X", price="100,00", cat="c5609731", sku="A1")]),
    )
    assert run.status == SyncRun.Status.SUCCESS
    assert Category.objects.filter(external_id="112730886").count() == 0
    assert Product.objects.get(sku="A1").is_active is True
