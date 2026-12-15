"""Порядок характеристик усередині групи = порядок з адмінки, а НЕ алфавіт.

⚠️ ЩО ТУТ ЗАФІКСОВАНО. У `grouped_specs` тайбрейком стояла НАЗВА: `(sort, name)`. Оскільки
   у ~95% характеристик `Attribute.sort_order` лежить на дефолті (100) і в `specs_json` він
   до того ж не писався взагалі, ключ вироджувався в `(0, name)` — і група перевпорядковувалась
   за алфавітом. В адмінці замовник бачив «Управління», далі «…для монтажу» (там тайбрейк — id),
   а на сайті «Висота для монтажу» пролізала ПОПЕРЕД «Управління». Класична скарга
   «в адмінці порядок нормальний, на сайті влізло між ними».

   `specs_json` уже складений у правильному порядку (rebuild_denorm сортує по
   group.sort_order → pav.sort_order → attribute.sort_order → attribute_id), тому єдине, що має
   робити рендер, — НЕ ЗІПСУВАТИ його. Тайбрейк — позиція в списку.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest

from catalog.models import Attribute, AttributeGroup, Category, Product, ProductAttributeValue
from catalog.services.cards import grouped_specs

pytestmark = pytest.mark.django_db


# Порядок як в адмінці: «Управління» перед монтажними розмірами. За алфавітом було б навпаки —
# «Висота для монтажу» < «Глибина…» < «Управління».
SPECS = [
    {
        "g": "Загальні характеристики",
        "gs": 60,
        "code": "upravlinnia",
        "n": "Управління",
        "u": "",
        "v": "сенсорне",
    },
    {
        "g": "Загальні характеристики",
        "gs": 60,
        "code": "vysota_montazh",
        "n": "Висота для монтажу",
        "u": "мм",
        "v": "590",
    },
    {
        "g": "Загальні характеристики",
        "gs": 60,
        "code": "shyryna_montazh",
        "n": "Ширина для монтажу",
        "u": "мм",
        "v": "560",
    },
    {
        "g": "Загальні характеристики",
        "gs": 60,
        "code": "hlybyna_montazh",
        "n": "Глибина для монтажу",
        "u": "мм",
        "v": "550",
    },
]


@pytest.fixture
def product(db: Any) -> Product:
    cat = Category(external_id="5609722", name="Духові шафи", slug="dukhovi-shafy")
    cat.name_uk, cat.slug_uk = "Духові шафи", "dukhovi-shafy"
    cat.save()
    prod = Product(
        sku="X1",
        name="Тест",
        slug="test",
        category=cat,
        base_price=Decimal("1000"),
        price=Decimal("1000"),
    )
    prod.name_uk, prod.slug_uk = "Тест", "test"
    prod.specs_json = prod.specs_json_uk = SPECS
    prod.save()
    return prod


def test_order_follows_specs_json_not_alphabet(product: Product) -> None:
    """Головне: порядок зі specs_json зберігається, навіть коли `s` немає зовсім."""
    rows = grouped_specs(product, "uk")[0]["rows"]
    assert [r["name"] for r in rows] == [s["n"] for s in SPECS]


def test_explicit_sort_order_wins(product: Product) -> None:
    """А якщо `s` проставлений (замовник змінив порядок в адмінці) — виграє він."""
    specs = [dict(row, s=order) for row, order in zip(SPECS, (40, 10, 20, 30), strict=True)]
    product.specs_json = product.specs_json_uk = specs
    product.save(update_fields=["specs_json", "specs_json_uk"])

    rows = grouped_specs(product, "uk")[0]["rows"]
    assert [r["name"] for r in rows] == [
        "Висота для монтажу",
        "Ширина для монтажу",
        "Глибина для монтажу",
        "Управління",
    ]


def test_internal_position_key_does_not_leak(product: Product) -> None:
    """`_pos` — службовий; у відповідь API він потрапити не має."""
    for row in grouped_specs(product, "uk")[0]["rows"]:
        assert "_pos" not in row


# ---------------------------------------------------------------------------
# Зміна порядку в адмінці мусить дійти до specs_json
# ---------------------------------------------------------------------------


@pytest.fixture
def attribute(product: Product) -> Attribute:
    group = AttributeGroup.objects.create(
        name="Загальні характеристики", code="general", sort_order=60
    )
    attr = Attribute.objects.create(
        name="Управління",
        code="upravlinnia",
        group=group,
        value_type=Attribute.ValueType.STRING,
        sort_order=100,
    )
    ProductAttributeValue.objects.create(product=product, attribute=attr, value_string="сенсорне")
    Product.objects.filter(pk=product.pk).update(denorm_dirty=False)
    return attr


def _is_dirty(product: Product) -> bool:
    return Product.objects.filter(pk=product.pk, denorm_dirty=True).exists()


def test_sort_order_change_marks_products_dirty(product: Product, attribute: Attribute) -> None:
    """Інакше замовник міняє порядок в адмінці, а на сайті — тиша до наступного синку."""
    attribute.sort_order = 10
    attribute.save()

    assert _is_dirty(product)


def test_group_sort_order_change_marks_products_dirty(
    product: Product, attribute: Attribute
) -> None:
    attribute.group.sort_order = 5
    attribute.group.save()

    assert _is_dirty(product)


def test_unrelated_edit_leaves_products_alone(product: Product, attribute: Attribute) -> None:
    """Синонімів у specs_json немає — їх правка не має перебудовувати тисячі товарів."""
    attribute.aliases = ["Тип управления"]
    attribute.save()

    assert not _is_dirty(product)


@pytest.mark.parametrize("field", ["name_uk", "name_ru"])
def test_renaming_or_translating_attribute_marks_products(
    product: Product, attribute: Attribute, field: str
) -> None:
    """Назва лежить у specs_json ТЕКСТОМ: без перебудови переклад не з'являвся на сайті ніколи."""
    setattr(attribute, field, "Тип управления")
    attribute.save()

    assert _is_dirty(product)


# ---------------------------------------------------------------------------
# Порядок, виставлений перетягуванням У КАРТЦІ ТОВАРУ
# ---------------------------------------------------------------------------
#
# ⚠️ ЧОМУ ЦЕ ОКРЕМИЙ БЛОК. Колонка «Порядок» в інлайні характеристик зберігалась у БД і не
#    читалась НІДЕ: `rebuild_denorm` сортував лише по `Attribute.sort_order`. Тобто поле
#    вдавало роботу — менеджер перетягував/правив числа, денорм чесно перебудовувався, а на
#    картці порядок не мінявся жодного разу. Тести нижче тримають наскрізний ланцюг
#    «інлайн → rebuild_denorm → grouped_specs».


@pytest.fixture
def three_specs(product: Product) -> list[ProductAttributeValue]:
    """Три характеристики в одній групі з ОДНАКОВИМ Attribute.sort_order (дефолтні 100).

    Саме так виглядає реальність: у переважної більшості характеристик глобальний порядок
    не чіпали, тож розрізнити їх може тільки порядок усередині товару.
    """
    group = AttributeGroup.objects.create(name="Габарити", code="dims", sort_order=10)
    values = []
    for code, name in (("h", "Висота"), ("w", "Ширина"), ("d", "Глибина")):
        attr = Attribute.objects.create(
            name=name,
            code=code,
            group=group,
            value_type=Attribute.ValueType.STRING,
            sort_order=100,
        )
        attr.name_uk = name
        attr.save()
        values.append(
            ProductAttributeValue.objects.create(product=product, attribute=attr, value_string="1")
        )
    product.specs_json = product.specs_json_uk = []
    product.save(update_fields=["specs_json", "specs_json_uk"])
    return values


def _names(product: Product) -> list[str]:
    product.refresh_from_db()
    return [row["name"] for row in grouped_specs(product, "uk")[0]["rows"]]


def test_pav_sort_order_drives_card_order(
    product: Product, three_specs: list[ProductAttributeValue]
) -> None:
    """Головне: порядок з інлайна доїжджає до картки. Без цього drag&drop — декорація.

    Нумерація з ОДИНИЦІ — не примха тесту, а інваріант: 0 зарезервований під «не чіпали»
    (див. `_renumber_spec_order` в адмінці й тест про нову характеристику нижче).
    """
    from sync.services import rebuild_denorm

    height, width, depth = three_specs
    for pav, order in ((depth, 1), (height, 2), (width, 3)):
        ProductAttributeValue.objects.filter(pk=pav.pk).update(sort_order=order)

    rebuild_denorm([product.pk])

    assert _names(product) == ["Глибина", "Висота", "Ширина"]


def test_untouched_order_falls_back_to_attribute_sort_order(
    product: Product, three_specs: list[ProductAttributeValue]
) -> None:
    """Поки нічого не перетягували (усі pav.sort_order = 0) — працює порядок довідника."""
    from sync.services import rebuild_denorm

    height, width, depth = three_specs
    Attribute.objects.filter(pk=width.attribute_id).update(sort_order=10)
    Attribute.objects.filter(pk=height.attribute_id).update(sort_order=20)
    Attribute.objects.filter(pk=depth.attribute_id).update(sort_order=30)

    rebuild_denorm([product.pk])

    assert _names(product) == ["Ширина", "Висота", "Глибина"]


def test_new_spec_lands_after_the_ordered_ones(
    product: Product, three_specs: list[ProductAttributeValue]
) -> None:
    """🔴 Нова характеристика від синку не має лізти НА ВЕРХ впорядкованої групи.

    Синк створює рядок з дефолтним sort_order=0. Якби 0 просто вважався «дуже маленьким»,
    кожна нова характеристика щопрогону сідала б поверх усього, що менеджер розставив.
    Тому 0 означає «не чіпали» і йде ПІСЛЯ впорядкованих (де порядок вирішує довідник).
    """
    from sync.services import rebuild_denorm

    height, width, depth = three_specs
    for pav, order in ((depth, 1), (height, 2), (width, 3)):
        ProductAttributeValue.objects.filter(pk=pav.pk).update(sort_order=order)

    group = height.attribute.group
    newcomer = Attribute.objects.create(
        name="Клас енергоефективності",
        code="energy",
        group=group,
        value_type=Attribute.ValueType.STRING,
        sort_order=1,  # у довіднику він ПЕРШИЙ — і все одно має опинитись у кінці
    )
    newcomer.name_uk = "Клас енергоефективності"
    newcomer.save()
    ProductAttributeValue.objects.create(product=product, attribute=newcomer, value_string="A")

    rebuild_denorm([product.pk])

    assert _names(product) == ["Глибина", "Висота", "Ширина", "Клас енергоефективності"]


def test_compare_uses_global_order_not_per_product_rank(
    product: Product, three_specs: list[ProductAttributeValue]
) -> None:
    """🔴 /compare зводить рядки РІЗНИХ товарів — локальні ранги там мішати не можна.

    У товара A «Глибина» має ранг 2, у товара B «Вага» — ранг 1. Якби порівняння сортувало по
    рангу, «Вага» втиснулася б поперед «Глибини». Порівняння мусить іти за довідником ("as").
    """
    from catalog.services.cards import compare_products
    from sync.services import rebuild_denorm

    height, width, depth = three_specs
    group = height.attribute.group
    for pav, order in (
        (height.attribute_id, 10),
        (width.attribute_id, 20),
        (depth.attribute_id, 30),
    ):
        Attribute.objects.filter(pk=pav).update(sort_order=order)

    weight = Attribute.objects.create(
        name="Вага",
        code="weight",
        group=group,
        value_type=Attribute.ValueType.STRING,
        sort_order=40,
    )
    weight.name_uk = "Вага"
    weight.save()

    # Товар B має лише «Висоту» і «Вагу» — тобто у «Ваги» локальний ранг 1, як у «Ширини» в A.
    other = Product(
        sku="X2",
        name="Тест 2",
        slug="test-2",
        category=product.category,
        base_price=Decimal("1000"),
        price=Decimal("1000"),
    )
    other.name_uk, other.slug_uk = "Тест 2", "test-2"
    other.save()
    ProductAttributeValue.objects.create(
        product=other, attribute=height.attribute, value_string="1"
    )
    ProductAttributeValue.objects.create(product=other, attribute=weight, value_string="1")

    rebuild_denorm([product.pk, other.pk])

    rows = compare_products([product.pk, other.pk], "uk")["groups"][0]["rows"]

    assert [row["name"] for row in rows] == ["Висота", "Ширина", "Глибина", "Вага"]
