"""Прив'язка фасета до категорій (`Attribute.categories`) — щоб вона знову тихо не померла.

⚠️ ПЕРЕДІСТОРІЯ (14.08.2026). Поле `Attribute.categories` з підписом «У яких категоріях
   показувати/фільтрувати» існувало в моделі й було виведене в адмінці — і НЕ ЧИТАЛОСЬ ЖОДНИМ
   рядком продакшн-коду. Єдиний збіг у всьому проєкті був у `seed_demo`. Тобто контент-менеджер
   розставляв галочки, зберігав, ішов на сайт — і бачив рівно те саме. Мовчазна пастка того ж
   класу, що й колонка «Порядок» у характеристиках товару (див. test_spec_order).

Тому тут зафіксовано те, що найлегше зламати назад:
  1. чужий фасет у категорії не показується;
  2. прив'язка до БАТЬКА діє в підкатегорії (інакше її довелось би дублювати в кожну дитину);
  3. прив'язка до ДИТИНИ не ховає фасет у батьківському лістингу, куди її товари теж потрапляють;
  4. без прив'язки (порожньо) фасет показується всюди — це поведінка 99% характеристик;
  5. поза категорією (пошук, головна) не відсівається нічого.
"""

from __future__ import annotations

from typing import Any

import pytest

from catalog.models import Attribute, AttributeGroup, Category
from catalog.services.cache import invalidate_catalog_cache
from catalog.services.facets import build_facet_groups, get_facet_meta

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _clean_cache() -> Any:
    """Метадані фасетів кешуються — інакше тест побачив би прив'язку з попереднього."""
    invalidate_catalog_cache()
    yield
    invalidate_catalog_cache()


def _category(external_id: str, name: str, parent: Category | None = None) -> Category:
    category = Category(
        external_id=external_id, name=name, slug=f"cat-{external_id}", parent=parent
    )
    category.name_uk, category.slug_uk = name, category.slug
    category.save()
    return category


def _attribute(code: str, name: str, *categories: Category) -> Attribute:
    group, _ = AttributeGroup.objects.get_or_create(
        code="general", defaults={"name": "Загальні", "sort_order": 10}
    )
    attr = Attribute.objects.create(
        name=name,
        code=code,
        group=group,
        value_type=Attribute.ValueType.BOOL,
        is_filterable=True,
    )
    attr.name_uk = name
    attr.save()
    if categories:
        attr.categories.set(categories)
    return attr


@pytest.fixture
def tree() -> dict[str, Category]:
    fridges = _category("100", "Холодильники")
    two_door = _category("101", "Двокамерні", parent=fridges)
    washers = _category("200", "Пральні машини")
    return {"fridges": fridges, "two_door": two_door, "washers": washers}


@pytest.fixture
def attrs(tree: dict[str, Category]) -> None:
    _attribute("no_frost", "No Frost", tree["fridges"])
    _attribute("vidzhym", "Віджим", tree["washers"])
    _attribute("energy", "Клас енергоспоживання")  # без прив'язки — всюди


# Лічильники ненульові для ВСІХ трьох: відсів має робити прив'язка, а не порожні дані.
COUNTS = {"no_frost": {"1": 7}, "vidzhym": {"1": 5}, "energy": {"1": 12}}


def _codes(category: Category | None) -> list[str]:
    groups = build_facet_groups(COUNTS, {}, get_facet_meta("uk"), "uk", category)
    return sorted(g["code"] for g in groups)


def test_foreign_facet_hidden_in_category(tree: dict[str, Category], attrs: None) -> None:
    """«Віджим» не має теліпатись у холодильниках — власне те, що просив замовник."""
    assert _codes(tree["fridges"]) == ["energy", "no_frost"]
    assert _codes(tree["washers"]) == ["energy", "vidzhym"]


def test_parent_binding_reaches_subcategory(tree: dict[str, Category], attrs: None) -> None:
    """Прив'язка до «Холодильників» діє у «Двокамерних» — дублювати її в дітей не треба."""
    assert _codes(tree["two_door"]) == ["energy", "no_frost"]


def test_child_binding_survives_in_parent_listing(tree: dict[str, Category]) -> None:
    """Фасет, прив'язаний до дитини, не зникає в батьку: його товари в тому ж лістингу.

    Інакше вийшов би найгірший стан — лічильник ненульовий, а фільтра немає.
    """
    _attribute("inverter", "Інверторний", tree["two_door"])

    groups = build_facet_groups(
        {"inverter": {"1": 3}}, {}, get_facet_meta("uk"), "uk", tree["fridges"]
    )

    assert [g["code"] for g in groups] == ["inverter"]


def test_unbound_attribute_shows_everywhere(tree: dict[str, Category], attrs: None) -> None:
    assert "energy" in _codes(tree["fridges"])
    assert "energy" in _codes(tree["washers"])


def test_no_category_means_no_filtering(attrs: None) -> None:
    """Пошук і головна йдуть без категорії — там відсівати нічого."""
    assert _codes(None) == ["energy", "no_frost", "vidzhym"]


def test_binding_cannot_conjure_a_facet_without_products(tree: dict[str, Category]) -> None:
    """Прив'язка вміє ХОВАТИ, але не ПОКАЗУВАТИ: «Bosch (0)» назад не повертається."""
    _attribute("no_frost", "No Frost", tree["fridges"])

    groups = build_facet_groups({}, {}, get_facet_meta("uk"), "uk", tree["fridges"])

    assert groups == []


def test_deep_binding_reaches_third_level(tree: dict[str, Category]) -> None:
    """Дерево буває глибше двох рівнів — прив'язка до кореня має діяти й на онуках."""
    grandchild = _category("102", "Двокамерні No Frost", parent=tree["two_door"])
    _attribute("no_frost", "No Frost", tree["fridges"])

    groups = build_facet_groups({"no_frost": {"1": 4}}, {}, get_facet_meta("uk"), "uk", grandchild)

    assert [g["code"] for g in groups] == ["no_frost"]


# ---------------------------------------------------------------------------
# Дві дірки, знайдені на рев'ю
# ---------------------------------------------------------------------------


def test_virtual_category_keeps_all_facets(tree: dict[str, Category], attrs: None) -> None:
    """🔴 «Уцінка» збирає товари з УСЬОГО дерева по токену, а не по FK.

    Рахувати їй гілку по `path` = branch з однієї себе, і жодна прив'язана характеристика туди
    не влізе: сторінка втратила б майже всі фасети при ненульових лічильниках. Відсів там просто
    вимкнений.
    """
    sale = Category(external_id="900", name="Уцінка", slug="ucinka", virtual_tokens=["cond:2"])
    sale.name_uk, sale.slug_uk = "Уцінка", "ucinka"
    sale.save()

    assert _codes(sale) == ["energy", "no_frost", "vidzhym"]


def test_selected_value_never_becomes_an_invisible_filter(
    tree: dict[str, Category], attrs: None
) -> None:
    """🔴 Фільтр, уже обраний у query-string, ховати НЕ МОЖНА.

    `parse_facet_params` розбирає параметри по повному meta, тож лістинг його однаково накладе.
    Сховати групу означало б: товарів мало, у сайдбарі фасета немає, чипа «Активні фільтри»
    немає — зняти галочку нема де. Тому обране показується навіть у чужій категорії.
    """
    groups = build_facet_groups(
        COUNTS, {"vidzhym": ["1"]}, get_facet_meta("uk"), "uk", tree["fridges"]
    )

    assert "vidzhym" in [g["code"] for g in groups]


def test_unselected_foreign_facet_still_hidden(tree: dict[str, Category], attrs: None) -> None:
    """Зворотний бік попереднього: виняток діє ТІЛЬКИ на обране, решта ховається як і раніше."""
    groups = build_facet_groups(
        COUNTS, {"energy": ["1"]}, get_facet_meta("uk"), "uk", tree["fridges"]
    )

    assert "vidzhym" not in [g["code"] for g in groups]
