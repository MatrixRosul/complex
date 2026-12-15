import { notFound } from "next/navigation";

import { getDictionary, getT } from "@/i18n/dictionary";
import { localeHreflang, localePath, locales, type Locale } from "@/i18n/config";
import { resolveCategoryPathById } from "@/lib/catalog-path";
import { formatPrice, plural } from "@/lib/format";
import type { BreadcrumbOut, CatalogResponse } from "@/lib/api/types";
import type { SearchParams } from "@/components/catalog/catalog-results";

/**
 * SEO лістингу каталогу — спільне для /catalog і /catalog/{шлях}.
 *
 * ⚠️ УСЕ ЗБИРАЄТЬСЯ ЛИШЕ З РЕАЛЬНИХ ДАНИХ ВИДАЧІ. Раніше всі 43 категорії мали однаковий
 * meta description «Побутова техніка» (успадкований з layout) — для пошуковика це 43 дублі.
 * Тепер опис будується з назви, кількості й мінімальної ціни. Немає чого сказати чесно
 * (порожня категорія) → description не задаємо взагалі, а не вигадуємо.
 */

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3001";

/**
 * Номер сторінки з query-string. Невалідний (`?page=abc`, `?page=0`, `?page=1.5`) → 404:
 * інакше кожне сміття в параметрі давало б окрему «сторінку» з дублем першої.
 */
export function pageFromParams(sp: SearchParams): number {
  const raw = Array.isArray(sp.page) ? sp.page[0] : sp.page;
  if (raw === undefined || raw === "") return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) notFound();
  return n;
}

/** Сторінка за межами видачі (`?page=99` при 3 сторінках) — 404, а не порожня сітка з 200. */
export function assertPageInRange(page: number, data: CatalogResponse): void {
  if (page > 1 && page > data.pages) notFound();
}

/** «?page=N» лише для N ≥ 2: перша сторінка канонічна без параметра. */
export function withPage(path: string, page: number): string {
  return page > 1 ? `${path}?page=${page}` : path;
}

/**
 * «Холодильники: 24 моделі від 11 475 грн. Complex — Побутова техніка.»
 * null, якщо товарів немає або ціна невідома — тоді краще без опису, ніж з вигаданим.
 */
export function listingDescription(
  locale: Locale,
  name: string,
  data: Pick<CatalogResponse, "total" | "price_range">,
): string | null {
  const min = data.price_range?.min;
  if (!data.total || !min || min <= 0) return null;

  const t = getT(locale);
  const brand = getDictionary(locale).brand;
  return plural(
    locale,
    data.total,
    t("catalog.metaDescription", {
      category: name,
      n: data.total,
      price: formatPrice(min, locale),
      shop: brand.name,
      tagline: brand.tagline,
    }),
  );
}

/**
 * hreflang для категорії. Слаги ЛОКАЛІЗОВАНІ (uk: kholodylnyky / ru: kholodilniki), тож
 * альтернатива — це шлях тієї ж категорії (за external_id) у дереві ІНШОЇ мови, а не
 * той самий URL з підміненою локаллю. Мови, де категорії не знайшлось, просто пропускаємо.
 *
 * ⚠️ Без цього сторінки категорій успадковували hreflang з кореневого layout — тобто
 * вказували як альтернативу ГОЛОВНУ (/uk, /ru), а не себе.
 */
export async function categoryPaths(externalId: string): Promise<Partial<Record<Locale, string>>> {
  const entries = await Promise.all(
    locales.map(async (l) => {
      const path = await resolveCategoryPathById(externalId, l);
      return [l, path ? localePath(l, `/catalog/${path.join("/")}`) : null] as const;
    }),
  );
  return Object.fromEntries(entries.filter(([, p]) => p !== null)) as Partial<
    Record<Locale, string>
  >;
}

/** { "uk-UA": "/uk/…", "ru-UA": "/ru/…" } з урахуванням сторінки пагінації. */
export function hreflangMap(
  paths: Partial<Record<Locale, string>>,
  page: number,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of locales) {
    const p = paths[l];
    if (p) out[localeHreflang[l]] = withPage(p, page);
  }
  return out;
}

/**
 * BreadcrumbList (schema.org) — Головна → … → поточна категорія.
 * URL абсолютні: Google не резолвить відносні `item` у JSON-LD.
 */
export function breadcrumbJsonLd(
  locale: Locale,
  crumbs: BreadcrumbOut[],
): string {
  const t = getT(locale);
  const items = [
    { name: t("nav.home"), path: localePath(locale, "/") },
    ...crumbs.map((c, i) => ({
      name: c.name,
      path: localePath(
        locale,
        `/catalog/${crumbs
          .slice(0, i + 1)
          .map((x) => x.slug)
          .join("/")}`,
      ),
    })),
  ];

  const json = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: new URL(item.path, SITE_URL).toString(),
    })),
  };

  // `<` екрануємо: назва категорії з «</script>» інакше закрила б тег достроково.
  return JSON.stringify(json).replace(/</g, "\\u003c");
}
