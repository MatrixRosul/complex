"""Redis-кеш каталогу: ключі, TTL, інвалідація (ARCHITECTURE §2.2, ADR-003).

⚠️ МОВА — ЧАСТИНА КОЖНОГО КЛЮЧА. Інакше перший запит українською нагріє кеш, а російський
   користувач отримає українське дерево категорій. Це не гіпотетично: `cat:tree` без `:{lang}`
   — класичний спосіб «здати» RU-версію сайту в перший же день.

Що кешуємо і чому саме це:
  * **дерево категорій** — 24 вузли, змінюється раз на місяць, читається на КОЖНІЙ сторінці
    (мегаменю). Ідеальний кандидат: висока частота читання, майже нульова частота запису.
  * **метадані фасетів** (підписи, одиниці, порядок, опції) — беруться з EAV, змінюються раз на
    тиждень, а потрібні на кожен запит каталогу.

Що НЕ кешуємо принципово:
  * **лічильники фасетів і списки товарів.** Ключем був би (категорія × усі активні фільтри ×
    сортування × сторінка × мова) — комбінаторний вибух, при якому hit-rate прагне нуля, а Redis
    забивається сміттям. Вони й так рахуються одним індексованим запитом по GIN (ADR-008).
  * **ціни й наявність.** Це те, заради чого існує /products/bulk (ADR-017). Кешувати їх —
    означає повернути протухлі ціни, від яких ми тікали.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Sequence
from typing import Final

import requests
from django.conf import settings
from django.core.cache import cache
from django.db import transaction

log = logging.getLogger(__name__)

__all__ = [
    "BRANDS_TTL",
    "COLLECTIONS_TTL",
    "FACET_META_TTL",
    "TREE_TTL",
    "brands_key",
    "collections_key",
    "facet_meta_key",
    "invalidate_catalog_cache",
    "invalidate_collections_cache",
    "revalidate_frontend",
    "revalidate_products",
    "schedule_revalidate",
    "tree_key",
]

# Короткий TTL — це не «оптимізація», а СТРАХОВКА: якщо сигнал інвалідації десь не спрацював
# (нова модель, bulk-операція в обхід save()), кеш самозагоїться максимум за годину, а не
# «ніколи, до наступного деплою» (той самий принцип, що й heal-задачі в ADR-011).
TREE_TTL: Final[int] = 3600  # 1 год
FACET_META_TTL: Final[int] = 3600  # 1 год
BRANDS_TTL: Final[int] = 3600  # 1 год — рядок брендів на головній (services/brands.py)

# ⚠️ 5 хв, а не година. Добірки на головній — це те, ЧИМ ЗАМОВНИК КЕРУЄ РУКАМИ: поставив
#    «Рекомендований» в адмінці → хоче побачити товар у «Хітах продажів», а не через годину.
#    post_save по Product зносить ключ одразу (див. invalidate_collections_cache), TTL лишається
#    страховкою на випадок bulk_update у синку, який сигналів не шле взагалі.
COLLECTIONS_TTL: Final[int] = 300  # 5 хв

# ⚠️ `v2` — НЕ прикраса. У вузол дерева додалось поле `show_in_quick_nav` (рядок розділів під
#    шапкою). Redis після деплою ще годину віддає СТАРІ словники, де цього ключа немає, — і
#    замовник, поставивши галочку в адмінці, бачив би, що «нічого не працює», без жодної
#    помилки в логах. Зміна префікса робить старий кеш недосяжним миттєво.
#    Правило на майбутнє: змінив форму вузла в `_serialize` — підніми версію тут.
_TREE_PREFIX: Final[str] = "cat:tree:v2"
# ⚠️ Те саме правило, що й для дерева, і з тієї ж причини. `v2` тут з'явився, коли в метадані
#    фасета додався ключ `categories` (прив'язка фільтра до категорій). Без підняття версії
#    старий словник без цього ключа жив би ще годину, `info.get("categories")` повертав би None,
#    відсіву не було б — і перша ж перевірка після деплою дала б «поставив галочку, не працює».
_FACET_META_PREFIX: Final[str] = "facets:meta:v2"
_COLLECTIONS_PREFIX: Final[str] = "cat:collections"
_BRANDS_KEY: Final[str] = "cat:brands"

# Теги кешу Next (frontend/src/lib/api/http.ts). Тримаємо список тут, бо саме бекенд
# знає, ЩО він змінив; ендпоінт /api/revalidate свідомо дурний і лише скидає передане.
DEFAULT_REVALIDATE_TAGS: Final[list[str]] = [
    "categories:uk",
    "categories:ru",
    "banners:uk",
    "banners:ru",
    # Назва бренду чи характеристики стоїть і в лістингу, і в картці товару.
    "catalog:uk",
    "catalog:ru",
    "products:uk",
    "products:ru",
]

#: До скількох товарів скидаємо поштучно (`product:{id}:{lang}`). Більше — одним тегом на всі
#: картки: сотні тегів в одному запиті не дешевші, а після синку змінився й так увесь каталог.
MAX_PRODUCT_TAGS: Final[int] = 20


def tree_key(lang: str) -> str:
    return f"{_TREE_PREFIX}:{lang}"


def brands_key() -> str:
    """⚠️ ЄДИНИЙ ключ каталогу БЕЗ мови — і це не забудькуватість. `Brand.name` не перекладний
    (власна назва, DATA_MODEL §2.2), як і `slug` з лічильником. Ділити ті самі 12 рядків на
    `:uk` і `:ru` означало б удвічі більше промахів кешу за ідентичні дані.
    """
    return _BRANDS_KEY


def facet_meta_key(lang: str) -> str:
    return f"{_FACET_META_PREFIX}:{lang}"


def collections_key(lang: str) -> str:
    """⚠️ БЕЗ `limit` у ключі. Кеш тримає МАКСИМАЛЬНУ вибірку, а зріз під `?limit=` робиться вже
    в Python. Інакше ключ став би (мова × limit), і кожен новий limit з фронту заводив би свою
    копію добірок — а інвалідація мусила б знати ВСІ limit'и, які колись хтось запитав.
    """
    return f"{_COLLECTIONS_PREFIX}:{lang}"


def invalidate_catalog_cache() -> None:
    """Зносить дерево категорій і метадані фасетів для ОБОХ мов.

    ⚠️ Свідомо тупо: б'ємо по всіх мовах одразу. Точкова інвалідація («змінилась лише RU-назва
    категорії → знести лише `cat:tree:ru`») economить мікросекунди і коштує цілого класу багів
    «забули інвалідувати другу мову». Ключів тут одиниці — не той масштаб, щоб хитрувати.

    ⚠️ БЕЗ `cache.clear()`: він зносить ВЕСЬ Redis db1 — сесії (`cached_db`), кеш синглтона
    SiteSettings, троттлінг. Видаляємо рівно свої ключі.
    """
    keys = [tree_key(lang) for lang in ("uk", "ru")]
    keys += [facet_meta_key(lang) for lang in ("uk", "ru")]
    keys += [collections_key(lang) for lang in ("uk", "ru")]
    keys.append(brands_key())
    try:
        cache.delete_many(keys)
    except Exception:
        # Кеш недоступний — це не привід валити збереження в адмінці. TTL добере своє.
        log.warning("Не вдалося інвалідувати кеш каталогу", exc_info=True)

    schedule_revalidate(DEFAULT_REVALIDATE_TAGS)


_pending = threading.local()


def schedule_revalidate(tags: Sequence[str]) -> None:
    """Скинути теги Next ПІСЛЯ коміту, одним запитом на транзакцію.

    🔴 ПІСЛЯ коміту — обов'язково. Адмінка зберігає форму в транзакції: скинувши кеш усередині
       неї, ми дозволяємо Next перечитати API ДО коміту і закешувати СТАРІ дані ще на пів години.

    Один запит — бо збереження характеристики з двадцятьма варіантами стріляє двадцять одним
    сигналом, а кожен POST — це до 3 с очікування людини в адмінці.
    """
    if not getattr(settings, "NEXT_REVALIDATE_URL", ""):
        return
    if not hasattr(_pending, "tags"):
        _pending.tags = {}
    _pending.tags.update(dict.fromkeys(tags))  # dict, а не set: зберігаємо порядок
    transaction.on_commit(_flush_revalidate)


def _flush_revalidate() -> None:
    tags = list(getattr(_pending, "tags", {}))
    _pending.tags = {}
    if tags:
        revalidate_frontend(tags)


def revalidate_products(product_ids: Sequence[int]) -> None:
    """Змінились товари → їхні картки, лістинги й головна мають оновитись одразу.

    🔴 САМЕ ЦЬОГО БРАКУВАЛО. Збереження товару скидало лише добірки головної, а картка
       чекала на TTL: 30 хв кешу сторінки + 30 хв кешу даних, і кожен шар спершу ще раз
       віддає старе. На сайті з малим трафіком переклад доїжджав 1–3 години.
    """
    if not product_ids:
        return
    langs = ("uk", "ru")
    tags = [f"catalog:{lang}" for lang in langs]
    if len(product_ids) <= MAX_PRODUCT_TAGS:
        tags += [f"product:{pid}:{lang}" for pid in product_ids for lang in langs]
    else:
        tags += [f"products:{lang}" for lang in langs]
    schedule_revalidate(tags)


def revalidate_frontend(tags: list[str] | None = None) -> None:
    """Попросити Next скинути свій кеш ЗАРАЗ, а не чекати TTL.

    🔴 БЕЗ ЦЬОГО ЗМІНА В АДМІНЦІ ДОЇЖДЖАЄ ДО САЙТУ ДО ГОДИНИ. Next кешує відповіді
    каталогу на `TTL.tree = 3600`, тож свого Redis нам мало: ми чистимо СВІЙ кеш, а
    фронт продовжує віддавати старе. Для замовника це виглядало як зламана функція —
    він завантажував емблему категорії, оновлював сторінку й бачив типовий значок.

    ⚠️ Помилки навмисно ковтаються. Фронт може бути недоступний (локальна розробка без
    `npm run dev`, деплой), і це не привід валити збереження в адмінці: у найгіршому разі
    дані оновляться за TTL, тобто повернемось до старої поведінки, а не зламаємось.

    Порожній `NEXT_REVALIDATE_URL` → функція нічого не робить (штатний режим локалі).
    """
    url = getattr(settings, "NEXT_REVALIDATE_URL", "")
    if not url:
        return

    if not url.startswith(("http://", "https://")):
        log.warning("NEXT_REVALIDATE_URL має бути http(s), а не %r — пропускаю", url[:24])
        return

    try:
        # Короткий таймаут: це побічна дія збереження в адмінці, людина не має
        # чекати на мережу фронту.
        requests.post(
            url,
            json={"tags": tags or DEFAULT_REVALIDATE_TAGS},
            headers={"X-Revalidate-Secret": getattr(settings, "NEXT_REVALIDATE_SECRET", "") or ""},
            timeout=3,
        )
    except Exception:
        log.warning("Не вдалося скинути кеш фронту (%s)", url, exc_info=True)


def invalidate_collections_cache() -> None:
    """Зносить ТІЛЬКИ добірки для головної (обидві мови).

    ⚠️ Окремо від `invalidate_catalog_cache()` навмисно. Цю функцію смикає post_save по Product —
    тобто вона спрацьовує НА КОЖНЕ збереження товару в адмінці. Знести заразом дерево категорій
    і метадані фасетів (24 вузли + весь EAV, які до товару стосунку не мають) означало б
    перебудовувати їх щоразу, коли контент-менеджер поправив опис одного холодильника.
    """
    try:
        cache.delete_many([collections_key(lang) for lang in ("uk", "ru")])
    except Exception:
        log.warning("Не вдалося інвалідувати кеш добірок", exc_info=True)

    # Добірки головної фронт тримає під тегом `catalog:{lang}`.
    schedule_revalidate(["catalog:uk", "catalog:ru"])
