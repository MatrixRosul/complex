import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { getT } from "@/i18n/dictionary";
import { localePath, type Locale } from "@/i18n/config";

/**
 * Хлібні крихти. Серверний компонент — жодного інтерактиву тут не потрібно.
 *
 * ⚠️ ОДИН РЯДОК ІЗ ГОРИЗОНТАЛЬНИМ СКРОЛОМ, А НЕ `flex-wrap` (пряма правка замовника).
 * На телефоні шлях «Головна › Вбудована побутова техніка › Вбудовані духові шафи ›
 * Духова шафа Bosch HBA534EB3» переносився в 3–4 рядки й з'їдав ~90 px першого екрана —
 * більше, ніж сам заголовок товару. Перенос прибрано: крихти лишаються однорядковою
 * смугою, яку можна гортнути пальцем, як бар розділів під ними.
 *
 * `-mx-4 px-4` (і `-mx-8 px-8` на lg) — щоб смуга скролилась ДО КРАЮ ЕКРАНА, а не до
 * внутрішнього паддінга контейнера: інакше останній пункт обрізається з відступом і
 * виглядає не як «є ще текст», а як зламана верстка. Паддінг повертає текст на місце.
 */
export function Breadcrumbs({
  locale,
  items,
}: {
  locale: Locale;
  items: { label: string; href?: string }[];
}) {
  const t = getT(locale);

  return (
    <nav aria-label="breadcrumb" className="no-scrollbar -mx-4 overflow-x-auto px-4 lg:-mx-8 lg:px-8">
      <ol className="flex w-max items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
        <li className="flex shrink-0 items-center gap-1">
          <Link href={localePath(locale)} className="hover:text-foreground">
            {t("nav.home")}
          </Link>
          <ChevronRight aria-hidden className="size-3" />
        </li>

        {items.map((item, i) => {
          const isLast = i === items.length - 1;

          return (
            <li key={`${item.label}-${i}`} className="flex shrink-0 items-center gap-1">
              {isLast || !item.href ? (
                <span aria-current={isLast ? "page" : undefined} className="text-foreground">
                  {item.label}
                </span>
              ) : (
                <>
                  <Link href={item.href} className="hover:text-foreground">
                    {item.label}
                  </Link>
                  <ChevronRight aria-hidden className="size-3" />
                </>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
