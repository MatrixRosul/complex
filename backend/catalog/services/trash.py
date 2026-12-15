"""Корзина товарів: м'яке видалення, відновлення, видалення назавжди.

⚠️ ЧОМУ ВИДАЛЕННЯ ТУТ М'ЯКЕ. Справжній `DELETE` товару — це не «прибрати картку», а знищення
   кількох незалежних масивів даних через CASCADE: фото (`ProductImage`), характеристики
   (`ProductAttributeValue`), склад варіантів, історія цін (`PriceHistory`), знімки синку для
   відкату (`sync.ProductPriceSnapshot`), черга ШІ-збору (`aispecs.SpecHarvestJob`). Нічого з
   цього людина назад не введе.

🔴 ДРУГА ПРИЧИНА — ВОСКРЕСІННЯ. Проєкція офферів створює товари по `INSERT … ON CONFLICT (sku)
   DO NOTHING` (sync/services.py). Ключ ідемпотентності — артикул. Фізично видалений товар
   зникає з таблиці, його рядок у прайсі — ні, тож наступний прогін створює його ЗАНОВО:
   порожнім, без фото й без жодної ручної правки. Тобто hard-delete насправді означає
   «обнулити картку», а не «видалити товар». Рядок у корзині з таблиці не зникає — і саме тому
   `ON CONFLICT` його бачить і мовчить.

⚠️ `is_active` ці функції НЕ ЧІПАЮТЬ, і це навмисно. Видаленість — окрема вісь: читання на
   сайті фільтрує і `is_active`, і `is_deleted`. Якби видалення гасило `is_active`, відновлення
   не знало б, чи товар був прихований ДО викидання, — і мовчки виставляло б на вітрину те, що
   менеджер свідомо ховав.
"""

from __future__ import annotations

import logging

from django.db import transaction
from django.db.models import QuerySet
from django.utils import timezone

from catalog.models import Product
from catalog.services.cache import invalidate_collections_cache, revalidate_products
from catalog.services.denorm import schedule_dirty_rebuild

log = logging.getLogger(__name__)

__all__ = ["move_to_trash", "purge", "restore", "still_in_price_sheet"]


@transaction.atomic
def move_to_trash(queryset: QuerySet[Product], user=None) -> int:
    """Перекласти товари в корзину. Повертає кількість."""
    ids = list(queryset.values_list("pk", flat=True))
    count = queryset.update(
        is_deleted=True,
        deleted_at=timezone.now(),
        deleted_by=user if user and user.is_authenticated else None,
        updated_at=timezone.now(),
    )
    if count:
        # ⚠️ `queryset.update()` не шле post_save, тож сигнал інвалідації не спрацює сам.
        #    Без цього викинутий «хіт продажів» висів би на головній ще до 5 хвилин.
        invalidate_collections_cache()
        revalidate_products(ids)  # інакше картка ще пів години відкривалась би зі старого кешу
        log.info("Корзина: у корзину переміщено %s товар(ів)", count)
    return count


@transaction.atomic
def restore(queryset: QuerySet[Product]) -> int:
    """Повернути товари з корзини рівно в той стан видимості, який був до викидання."""
    count = queryset.update(
        is_deleted=False,
        deleted_at=None,
        deleted_by=None,
        denorm_dirty=True,
        updated_at=timezone.now(),
    )
    if count:
        invalidate_collections_cache()
        schedule_dirty_rebuild()
        log.info("Корзина: відновлено %s товар(ів)", count)
    return count


def still_in_price_sheet(queryset: QuerySet[Product]) -> int:
    """Скільки з цих товарів синк створить заново, якщо видалити їх фізично.

    Критерій той самий, що й у проєкції: активний оффер з таким артикулом у активному
    джерелі. Потрібно, щоб «Видалити назавжди» могло чесно попередити, а не мовчки
    приректи менеджера на повернення тих самих карток через кілька годин.
    """
    from sync.models import SupplierOffer

    skus = list(queryset.values_list("sku", flat=True))
    if not skus:
        return 0
    return (
        SupplierOffer.objects.filter(sku__in=skus, is_active=True, price_source__is_active=True)
        .values("sku")
        .distinct()
        .count()
    )


@transaction.atomic
def purge(queryset: QuerySet[Product]) -> int:
    """Видалити фізично. Незворотно — разом з фото, характеристиками й історією цін."""
    count = queryset.count()
    if count:
        queryset.delete()
        invalidate_collections_cache()
        log.warning("Корзина: НАЗАВЖДИ видалено %s товар(ів)", count)
    return count
