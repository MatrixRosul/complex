import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { CategoryTiles } from "@/components/home/category-tiles";
import {
  CatalogResults,
  parseCatalogParams,
  type SearchParams,
} from "@/components/catalog/catalog-results";
import { api } from "@/lib/api";
import { resolveCatalogSlug } from "@/lib/catalog-path";
import type { CategoryOut } from "@/lib/api/types";
import { getT } from "@/i18n/dictionary";
import { localePath, toApiLang, type Locale } from "@/i18n/config";
import {
  assertPageInRange,
  breadcrumbJsonLd,
  categoryPaths,
  hreflangMap,
  listingDescription,
  pageFromParams,
  withPage,
} from "../catalog-seo";

/** ISR: ADR-023 — TTL для fetch-кешу лістингу (сама сторінка динамічна через searchParams). */
export const revalidate = 1800;

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ locale: Locale; slug: string[] }>;
  searchParams: Promise<SearchParams>;
}): Promise<Metadata> {
  const [{ locale, slug }, sp] = await Promise.all([params, searchParams]);

  // Не локаль у сегменті (боти стукають у шляхи з крапкою) → порожня мета, без запитів.
  const lang = toApiLang(locale);
  if (!lang) return {};

  const externalId = await resolveCatalogSlug(slug, lang);
  if (!externalId) return {};

  const page = pageFromParams(sp);
  const [data, paths] = await Promise.all([
    api.getCatalog({ category: externalId, page_size: 1 }, lang),
    categoryPaths(externalId),
  ]);
  const category = data.category;
  if (!category) return {};

  const t = getT(locale);

  /**
   * ⚠️ Назва БАТЬКА в title. Однакові назви живуть у різних гілках («Витяжки», «Кухонні
   * мийки», «Кавоварки, кавомашини», «Аксесуари до техніки»), і пошуковик бачив кілька
   * сторінок з однаковим title. Кореневі категорії батька не мають — їм не треба.
   */
  const parent = data.breadcrumbs.length >= 2 ? data.breadcrumbs[data.breadcrumbs.length - 2] : null;
  const baseTitle = parent ? `${category.name} — ${parent.name}` : category.name;
  const title = page > 1 ? `${baseTitle} — ${t("catalog.page")} ${page}` : baseTitle;

  const description = listingDescription(locale, category.name, data) ?? undefined;

  /**
   * Канонікал — ШЛЯХ КАТЕГОРІЇ З ДЕРЕВА, а не те, що прийшло в URL: резолвер знаходить
   * категорію і за самим останнім слагом (і за слагом іншої мови), тож різні URL вели
   * на одну категорію й кожен називав канонічним себе. ?page=2+ — канонічна сама на себе
   * (інша вибірка товарів); фільтри (?brand=…) — на чисту категорію.
   */
  const ownPath = paths[locale] ?? localePath(locale, `/catalog/${slug.join("/")}`);

  // og:image — своя картинка категорії з адмінки, немає → фото першого товару видачі.
  const image = category.image_url ?? data.items[0]?.main_image_url ?? null;

  return {
    title,
    description,
    alternates: {
      canonical: withPage(ownPath, page),
      languages: hreflangMap(paths, page),
    },
    openGraph: {
      title: baseTitle,
      description,
      url: withPage(ownPath, page),
      images: image ? [image] : undefined,
    },
  };
}

export default async function CatalogPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: Locale; slug: string[] }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ locale, slug }, sp] = await Promise.all([params, searchParams]);

  const t = getT(locale);

  const lang = toApiLang(locale);
  if (!lang) notFound();

  // Слаг → external_id по РЕАЛЬНОМУ дереву категорій (lib/catalog-path.ts), а не по мокам.
  // Слаги локалізовані (uk: velyka-pobutova-tekhnika / ru: krupnaia-bytovaia-tekhnyka),
  // тому резолвер має фолбек на іншу мову — інакше перемикач мови давав би 404.
  const externalId = await resolveCatalogSlug(slug, lang);
  if (!externalId) notFound();

  const page = pageFromParams(sp);
  const data = await api.getCatalog(parseCatalogParams(sp, externalId), lang);
  if (!data.category) notFound();
  assertPageInRange(page, data);

  return (
    <div className="container-complex flex flex-col gap-5 py-6">
      <script
        type="application/ld+json"
        // Рядок уже екранований у breadcrumbJsonLd (`<` → \u003c).
        dangerouslySetInnerHTML={{ __html: breadcrumbJsonLd(locale, data.breadcrumbs) }}
      />

      <Breadcrumbs
        locale={locale}
        items={data.breadcrumbs.map((c, i) => ({
          label: c.name,
          href: localePath(
            locale,
            `/catalog/${data.breadcrumbs
              .slice(0, i + 1)
              .map((x) => x.slug)
              .join("/")}`,
          ),
        }))}
      />

      <h1 className="text-h1 text-foreground">{data.category.name}</h1>

      {/* Підкатегорії — ПЛИТКИ З ФОТО, а не текстові чіпи.
          ⚠️ Раніше тут був рядок чіпів, і завантажена в адмінці плитка підгрупи нікуди
          не потрапляла: поле є, API його віддає, а сайт малював саму назву. Замовниця
          спитала прямо — «для підгруп фото-плитки можна зробити в адмінці?». Можна було
          й тоді, просто результату не було видно. Тепер той самий компонент, що й на
          головній: своя картинка виграє, немає — фолбек на фото товару з підгрупи. */}
      {/*
        ⚠️ КАТЕГОРІЯ З ПІДГРУПАМИ — ЦЕ ВІТРИНА РОЗДІЛІВ, А НЕ СПИСОК ТОВАРІВ.
        Раніше під плитками одразу вивалювався весь асортимент розділу з фільтрами:
        «Велика побутова техніка» показувала 5 плиток і тут же 26 товарів упереміш —
        пральні поруч із витяжками. Замовник попросив прибрати цю купу: спершу людина
        обирає підрозділ, і вже там бачить товари з релевантними фільтрами.

        Листова категорія (підгруп немає) працює як раніше — інакше на ній не було б
        нічого взагалі.

        Місце під статті/добірки лишається нижче — коли з'явиться контент.
      */}
      {data.subcategories.length > 0 ? (
        <CategoryTiles
          categories={data.subcategories}
          locale={locale}
          title={t("catalog.subcategories")}
          hrefFor={(sub: CategoryOut) => localePath(locale, `/catalog/${slug.join("/")}/${sub.slug}`)}
          showCount
        />
      ) : (
        <CatalogResults data={data} locale={locale} />
      )}
    </div>
  );
}
