import { cn } from "@/lib/utils";
import { getT } from "@/i18n/dictionary";
import type { Locale } from "@/i18n/config";
import type { ProductDetail } from "@/lib/api/types";

import { AvailabilityBadge } from "./availability-badge";
import { ConditionBadge, PickupBadge } from "./product-badges";

/**
 * ПЕРША ПЛИТКА правої колонки: бренд, модель, артикул, статус наявності.
 *
 * Задача «Сайт §3» дослівно: «справа винести першу плитку (модель, артикул)». До цього
 * артикул був дрібним сірим рядком у шапці <BuyPanel>, над свічером варіантів, а бейдж
 * наявності — там же нижче. Тобто «що це за прилад» і «скільком це коштує» жили в одному
 * блоці, і око не мало де зупинитись. Тепер це дві окремі плитки: ідентифікація тут,
 * гроші й дії — у <BuyPanel>.
 *
 * ⚠️ МОДЕЛЬ = `mpn`, АРТИКУЛ = `sku`, і плутати їх не можна. `mpn` (manufacturer part
 * number) — заводське позначення, яке покупець гуглить і зіставляє з іншими магазинами
 * («SMV4HVX00E»). `sku` — НАШ внутрішній код із прайсу, за яким товар шукає менеджер.
 * Замовник назвав їх у порядку «модель, артикул» — цей порядок і збережено.
 *
 * ⚠️ Порожній рядок НЕ рендериться. `mpn` у прайсі Артура заповнений далеко не всюди;
 * «Модель: —» на пів каталогу виглядало б як поломка, а не як брак даних.
 *
 * Серверний компонент: тут нема жодного інтеракту, тягти заради трьох рядків клієнтський
 * JS немає сенсу. Бейджі всередині — клієнтські ("use client"), це нормально: серверний
 * компонент може їх рендерити, контекст i18n їм дає <Providers> з layout.
 */
export function IdentityPanel({
  product,
  locale,
  className,
}: {
  product: ProductDetail;
  locale: Locale;
  /** Місце блоку в сітці картки товару задає сторінка — див. page.tsx, grid-rows. */
  className?: string;
}) {
  const t = getT(locale);

  /**
   * ⚠️ БРЕНД — РЯДОК СПИСКУ, А НЕ ЗАГОЛОВОК ПЛИТКИ.
   *
   * Правка замовника: «до низу перенести модель повністю, а не просто продублювати
   * бренд». Раніше плитка починалась великим «Whirlpool» (text-h3) — тобто повторювала
   * одне слово з <h1>, що стояв вище, і не додавала нічого. Тепер над плиткою на ПК
   * стоїть повна назва з моделлю (див. сітку в page.tsx), а всередині — три рівноцінні
   * рядки ідентифікації: виробник, модель, артикул.
   */
  const rows = [
    /**
     * ⚠️ `desktopOnly` НА БРЕНДІ. На телефоні цей рядок стоїть над фото, у той самий
     * екран, де вже є <h1> — а бренд у назві товару і так є («Варильна поверхня
     * електрична **Gorenje** ECT641BCSC»). Тобто на мобільному він додає нуль змісту й
     * забирає рядок, через який ціна не влазить у перший екран. На ПК плитка стоїть
     * окремо від назви, там він доречний. Це та сама логіка «не дублювати бренд», лише
     * застосована до іншого екрана.
     */
    { label: t("product.brand"), value: product.brand?.name, desktopOnly: true },
    { label: t("product.model"), value: product.mpn, desktopOnly: false },
    { label: t("product.article"), value: product.sku, desktopOnly: false },
  ].filter((row) => row.value?.trim());

  return (
    /**
     * ⚠️ ДВА ВИГЛЯДИ ОДНОГО БЛОКУ, І ЦЕ НЕ ПРИКРАСА.
     *
     * До lg — суцільний рядок дрібним шрифтом («Виробник: Gorenje · Артикул: 2400110 ·
     * В наявності»), без рамки й підкладки: на телефоні цей блок стоїть НАД фото, і
     * кожен його зайвий піксель відсуває ціну за межу екрана. Плиткою він займав 120 px
     * і саме через неї ціна на телефоні не влазила в перший екран.
     *
     * Від lg — та сама плитка, що й була: рамка, підкладка, стовпчик рядків. Там вона
     * стоїть у правій колонці під назвою, місця вдосталь, і як плитка читається краще.
     *
     * Через це і `flex-wrap` замість `flex-col`: на телефоні рядки й бейджі течуть в
     * один рядок і переносяться лише коли справді не влазять; на lg — знову стовпчик.
     */
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs",
        "lg:flex-col lg:items-start lg:gap-3 lg:rounded-lg lg:border lg:border-border lg:bg-card lg:p-4 lg:text-sm",
        className,
      )}
    >
      {rows.length > 0 && (
        <dl className="flex flex-wrap items-center gap-x-3 gap-y-1.5 lg:flex-col lg:items-start lg:gap-1.5">
          {rows.map((row) => (
            <div
              key={row.label}
              className={cn(
                "items-baseline gap-1.5 lg:flex lg:gap-2",
                row.desktopOnly ? "hidden" : "flex",
              )}
            >
              <dt className="text-muted-foreground">{row.label}:</dt>
              {/* product-code → tabular-nums: артикули майже завжди цифрові, і в парі
                  «Модель / Артикул» вони мусять вирівнюватись по розряду. */}
              <dd className="product-code font-semibold text-foreground">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <AvailabilityBadge
          availability={product.availability}
          leadDays={product.order_lead_days}
          variant="badge"
        />
        <ConditionBadge condition={product.condition} />
        {/* Поруч із наявністю, а не в кутку фото: «є на складі» і «можна забрати» —
            сусідні за змістом факти, покупець читає їх однією реплікою. */}
        {product.pickup_available && <PickupBadge />}
      </div>
    </div>
  );
}
