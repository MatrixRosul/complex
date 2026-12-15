"""Інвалідація кешу каталогу (ARCHITECTURE §2.2).

Що саме змушує кеш протухнути:
  * `Category`      — дерево мегаменю (назва, іконка, порядок, активність);
  * `Attribute` / `AttributeOption` / `Unit` / `AttributeGroup` — ПІДПИСИ фасетів;
  * `Brand` / `Country` — підписи системних фасетів.

⚠️ `Product` тут НЕМАЄ навмисно. Кеш не тримає ані товарів, ані лічильників фасетів (cache.py
   пояснює чому), а лічильник товарів у дереві живе під TTL 1 год. Підписувати кожен з 10 000
   товарів на інвалідацію дерева означало б знімати кеш 10 000 разів за прогін синку — тобто
   не мати кешу взагалі саме тоді, коли він найпотрібніший.

⚠️ `post_delete` теж підписаний: видалення бренду або категорії має знести кеш так само, як
   зміна. Інакше зникла категорія лишається в мегаменю до кінця TTL.
"""

from __future__ import annotations

from django.db.models.signals import m2m_changed, post_delete, post_save, pre_save
from django.dispatch import receiver

from catalog.models import (
    Attribute,
    AttributeGroup,
    AttributeOption,
    Brand,
    Category,
    Country,
    Product,
    Unit,
)
from catalog.services.cache import invalidate_catalog_cache, invalidate_collections_cache
from catalog.services.denorm import schedule_dirty_rebuild

_WATCHED = (Category, Attribute, AttributeGroup, AttributeOption, Unit, Brand, Country)


@receiver(post_save, sender=Category)
@receiver(post_save, sender=Attribute)
@receiver(post_save, sender=AttributeGroup)
@receiver(post_save, sender=AttributeOption)
@receiver(post_save, sender=Unit)
@receiver(post_save, sender=Brand)
@receiver(post_save, sender=Country)
@receiver(post_delete, sender=Category)
@receiver(post_delete, sender=Attribute)
@receiver(post_delete, sender=AttributeGroup)
@receiver(post_delete, sender=AttributeOption)
@receiver(post_delete, sender=Unit)
@receiver(post_delete, sender=Brand)
@receiver(post_delete, sender=Country)
def _invalidate(sender, **kwargs) -> None:
    invalidate_catalog_cache()


# Злиття дублів (services/merge.py) мітить товари брудними через `.update()` і видаляє дубль —
# єдиний сигнал, який від цього лишається, — видалення переможеного запису.
@receiver(post_delete, sender=Brand)
@receiver(post_delete, sender=Country)
@receiver(post_delete, sender=AttributeOption)
def _rebuild_after_merge(sender, **kwargs) -> None:
    schedule_dirty_rebuild()


# ⚠️ ОКРЕМИЙ сигнал на `Attribute.categories` («у яких категоріях показувати фасет»).
#    post_save на Attribute тут НЕ РЯТУЄ: адмінка спершу зберігає сам об'єкт (post_save →
#    кеш знявся), а M2M пише ПІСЛЯ цього — тобто наступний запит одразу перезаливає кеш
#    старою прив'язкою, і замовник бачить «поставив галочку, фільтр не зник». Це та сама
#    пастка, що й з порядком характеристик.
@receiver(m2m_changed, sender=Attribute.categories.through)
def _invalidate_attr_categories(sender, action, **kwargs) -> None:
    if action in ("post_add", "post_remove", "post_clear"):
        invalidate_catalog_cache()


# ---------------------------------------------------------------------------
# Порядок характеристик: адмінка → specs_json
# ---------------------------------------------------------------------------
#
# ⚡ ЧОМУ ЦЕ ТУТ. Порядок характеристик на картці бере не адмінка «наживо», а денормалізована
#    проєкція `Product.specs_json` (її складає sync.services.rebuild_denorm). Тобто замовник
#    міняє `sort_order` в адмінці — і не бачить НІЧОГО: кеш каталогу знявся, а specs_json лишився
#    зі старим порядком до наступного прогону синку. Скарга «поміняв порядок, на сайті те саме»
#    росте звідси.
#
# ⚡ ЧОМУ САМЕ dirty, А НЕ ПЕРЕБУДОВА ТУТ-ТАКИ. Одна характеристика — це тисячі товарів;
#    перебудовувати їх синхронно в запиті адмінки = таймаут на «Зберегти». Ставимо
#    `denorm_dirty=True` і після коміту запускаємо перебудову у фоні (catalog/services/denorm).
#    🔴 Покладатись на `heal_denorm` з beat НЕ МОЖНА: на Heroku розкладу немає взагалі, і
#    переклад назви характеристики не з'являвся на сайті, доки товар не перезбережуть руками.
#
# ⚡ НАЗВИ Й ПЕРЕКЛАДИ — теж тут, з тієї самої причини: specs_json містить ТЕКСТ назви, одиниці
#    й варіанта обома мовами, а не посилання на довідник.
#
# ⚠️ Тільки на РЕАЛЬНУ зміну перелічених полів. Синк зберігає атрибути пачками, і мітити тисячі
#    товарів брудними на кожен його дотик означало б ганяти денорм по колу без потреби.

#: Поля довідників, які осідають у specs_json, — і шлях від них до товару.
_SPEC_FIELDS = {
    Attribute: (
        "name_uk",
        "name_ru",
        "sort_order",
        "group_id",
        "unit_id",
        "show_in_card",
        "is_comparable",
        "role",
    ),
    AttributeGroup: ("name_uk", "name_ru", "sort_order"),
    AttributeOption: ("value_uk", "value_ru", "slug"),
    Unit: ("name_uk", "name_ru"),
}
_SPEC_PATHS = {
    Attribute: "attr_values__attribute",
    AttributeGroup: "attr_values__attribute__group",
    AttributeOption: "attr_values__option",
    Unit: "attr_values__attribute__unit",
}


@receiver(pre_save, sender=Attribute)
@receiver(pre_save, sender=AttributeGroup)
@receiver(pre_save, sender=AttributeOption)
@receiver(pre_save, sender=Unit)
def _remember_spec_fields(sender, instance, **kwargs) -> None:
    instance._specs_changed = False
    if not instance.pk:
        return
    fields = _SPEC_FIELDS[sender]
    old = sender.objects.filter(pk=instance.pk).values(*fields).first()
    instance._specs_changed = bool(old) and any(
        (old[field] or None) != (getattr(instance, field) or None) for field in fields
    )


@receiver(post_save, sender=Attribute)
@receiver(post_save, sender=AttributeGroup)
@receiver(post_save, sender=AttributeOption)
@receiver(post_save, sender=Unit)
def _mark_specs_dirty(sender, instance, created, **kwargs) -> None:
    if created or not getattr(instance, "_specs_changed", False):
        return

    values = {_SPEC_PATHS[sender]: instance}

    # ⚠️ .update(), а не .save() у циклі: post_save на Product тут не потрібен (добірки на
    #    головній від порядку характеристик не залежать), а тисяча сигналів — залежить.
    if Product.objects.filter(**values).distinct().update(denorm_dirty=True):
        schedule_dirty_rebuild()


@receiver(post_save, sender=Product)
@receiver(post_delete, sender=Product)
def _invalidate_collections(sender, **kwargs) -> None:
    """Товар змінився → добірки на головній могли поїхати.

    ⚠️ Знімає ТІЛЬКИ ключі добірок (2 штуки), а не весь кеш каталогу. Цей сигнал стріляє на
       КОЖНЕ збереження товару, і тягнути за собою перебудову дерева категорій + метаданих
       фасетів було б чистим марнотратством: до одного холодильника вони стосунку не мають.

    ⚠️ Синк оновлює товари через bulk_update — сигналів він НЕ шле, і це нормально: там кеш
       добирає своє через TTL (5 хв). Сигнал тут заради адмінки — замовник ставить галочку
       «Рекомендований» і хоче побачити товар у «Хітах», а не чекати TTL.
    """
    invalidate_collections_cache()
