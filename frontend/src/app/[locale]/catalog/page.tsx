import type { Metadata } from "next";
import Link from "next/link";

import { CategoryIcon } from "@/components/layout/category-icon";
import {
  CatalogResults,
  parseCatalogParams,
  type SearchParams,
} from "@/components/catalog/catalog-results";
import { api } from "@/lib/api";
import { categoryIcon } from "@/lib/category-icons";
import { getT } from "@/i18n/dictionary";
import { localePath, localeToApiLang, locales, type Locale } from "@/i18n/config";
import {
  assertPageInRange,
  hreflangMap,
  listingDescription,
  pageFromParams,
  withPage,
} from "./catalog-seo";

/**
 * Корінь каталогу — увесь асортимент із фасетами.
 *
 * ⚠️ Чому сторінка взагалі з'явилась. «Перейти до каталогу» з порожнього кошика,
 * бажань, порівняння й checkout вело на ЗАШИТИЙ слаг категорії з моків
 * (`/catalog/velyka-pobutova-tehnika`). У реальній БД слаг інший
 * (`velyka-pobutova-tekhnika`), та ще й локалізований — усі чотири кнопки давали б 404.
 * `/catalog` мовонезалежний і не залежить від того, які категорії заведені.
 */
export const revalidate = 1800;

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ locale: Locale }>;
  searchParams: Promise<SearchParams>;
}): Promise<Metadata> {
  const [{ locale }, sp] = await Promise.all([params, searchParams]);
  const t = getT(locale);
  const page = pageFromParams(sp);

  // Той самий запит, що й нижче для сторінки (page_size 1) — лише total і діапазон цін.
  const data = await api.getCatalog({ page_size: 1 }, localeToApiLang[locale]);
  const title = page > 1 ? `${t("nav.catalog")} — ${t("catalog.page")} ${page}` : t("nav.catalog");

  return {
    title,
    description: listingDescription(locale, t("nav.catalog"), data) ?? undefined,
    alternates: {
      // ?page=2+ — канонічна сама на себе; фільтри — на чистий /catalog.
      canonical: withPage(localePath(locale, "/catalog"), page),
      // /catalog мовонезалежний — альтернатива відрізняється лише локаллю.
      languages: hreflangMap(
        Object.fromEntries(locales.map((l) => [l, localePath(l, "/catalog")])),
        page,
      ),
    },
  };
}

export default async function CatalogRootPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: Locale }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ locale }, sp] = await Promise.all([params, searchParams]);

  const t = getT(locale);
  const lang = localeToApiLang[locale];

  const page = pageFromParams(sp);
  const [data, categories] = await Promise.all([
    api.getCatalog(parseCatalogParams(sp), lang),
    api.getCategoryTree(lang),
  ]);
  assertPageInRange(page, data);

  return (
    <div className="container-complex flex flex-col gap-5 py-6">
      <h1 className="text-h1 text-foreground">{t("nav.catalog")}</h1>

      <nav aria-label={t("home.categories")} className="flex flex-wrap gap-2">
        {categories.map((cat) => (
          <Link
            key={cat.id}
            href={localePath(locale, `/catalog/${cat.slug}`)}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-sm text-foreground transition-colors hover:border-input"
          >
            <CategoryIcon name={categoryIcon(cat.slug)} className="size-4 text-muted-foreground" />
            {cat.name}
            <span className="text-xs text-muted-foreground tnum">{cat.products_count}</span>
          </Link>
        ))}
      </nav>

      <CatalogResults data={data} locale={locale} />
    </div>
  );
}
