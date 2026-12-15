import type { Metadata } from "next";
import Link from "next/link";
import { Phone } from "lucide-react";

import { SearchBar } from "@/components/layout/search-bar";
import {
  CatalogResults,
  parseCatalogParams,
  type SearchParams,
} from "@/components/catalog/catalog-results";
import { api } from "@/lib/api";
import { safe } from "@/lib/api/safe";
import { slugPathIn } from "@/lib/catalog-path";
import { formatPhone } from "@/lib/format";
import { FALLBACK_CONTACTS } from "@/lib/site";
import type { CategoryOut } from "@/lib/api/types";
import { getT } from "@/i18n/dictionary";
import { localePath, localeToApiLang, type Locale } from "@/i18n/config";

/**
 * «Популярні» = кінцеві категорії з найбільшою кількістю товарів, з реального дерева.
 * Беремо листя, а не корені: корінь «Велика побутова техніка» завжди був би першим
 * (рахує всіх нащадків), але людині, що шукала конкретне, він нічого не підказує.
 */
function popularLeaves(tree: CategoryOut[], limit: number): CategoryOut[] {
  const leaves: CategoryOut[] = [];
  const walk = (nodes: CategoryOut[]) => {
    for (const n of nodes) {
      if (n.children && n.children.length > 0) walk(n.children);
      else if (n.products_count > 0) leaves.push(n);
    }
  };
  walk(tree);
  return leaves.sort((a, b) => b.products_count - a.products_count).slice(0, limit);
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: Locale }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return {
    title: getT(locale)("search.submit"),
    // Сторінки пошуку індексувати не треба: нескінченний простір URL,
    // з якого краулер не вибереться, а цінності для індексу нуль.
    robots: { index: false, follow: true },
  };
}

/**
 * Пошук — GET /api/v1/search: FTS по `search_vector_{lang}` + trigram-фолбек на одруківки
 * («холодильнек» → 9 товарів, «Gorenge» → 8). Фасети працюють і тут: пошук — просто
 * інший спосіб звузити базовий набір, тому рендеримо той самий <CatalogResults>.
 */
export default async function SearchPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: Locale }>;
  searchParams: Promise<SearchParams>;
}) {
  const [{ locale }, sp] = await Promise.all([params, searchParams]);
  const t = getT(locale);

  const query = parseCatalogParams(sp);
  const q = query.q ?? "";

  if (!q) {
    return (
      <div className="container-complex flex flex-col gap-6 py-6">
        <h1 className="text-h1 text-foreground">{t("search.submit")}</h1>
        <SearchBar />
        <p className="text-sm text-muted-foreground">{t("search.emptyQuery")}</p>
      </div>
    );
  }

  const lang = localeToApiLang[locale];
  const data = await api.getCatalog(query, lang);

  /**
   * ⚠️ Другого поля пошуку тут більше немає: воно стояло просто під полем у шапці, і на
   * сторінці було два однакові інпути поспіль. Уточнити запит можна в шапці — там він і так є.
   */
  return (
    <div className="container-complex flex flex-col gap-5 py-6">
      <h1 className="text-h1 text-foreground">
        {t("search.resultsFor")}: <span className="text-muted-foreground">{q}</span>
      </h1>

      {data.total === 0 ? (
        <NothingFound locale={locale} />
      ) : (
        <CatalogResults data={data} locale={locale} />
      )}
    </div>
  );
}

/**
 * Порожня видача — НЕ глухий кут: популярні категорії з реального дерева й телефон магазину
 * (те саме джерело, що й у шапки: /cms/contacts → фолбек lib/site.ts). Жодного вигаданого
 * «вам може сподобатись» — лише реальні розділи каталогу.
 */
async function NothingFound({ locale }: { locale: Locale }) {
  const t = getT(locale);
  const lang = localeToApiLang[locale];

  const [tree, contacts] = await Promise.all([
    safe(api.getCategoryTree(lang), []),
    safe(api.getContacts(lang), FALLBACK_CONTACTS(lang)),
  ]);
  const popular = popularLeaves(tree, 8);
  const phone = contacts.phones[0];

  return (
    <div className="flex flex-col gap-6 rounded-lg border border-border bg-muted/40 p-6 sm:p-12">
      <div className="text-center">
        <p className="text-h3 text-foreground">{t("search.nothingFound")}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t("search.nothingFoundHint")}</p>
      </div>

      {popular.length > 0 && (
        <nav aria-labelledby="search-popular" className="flex flex-col items-center gap-3">
          <h2 id="search-popular" className="text-sm font-semibold text-foreground">
            {t("search.popularCategories")}
          </h2>
          <ul className="flex flex-wrap justify-center gap-2">
            {popular.map((cat) => {
              const path = slugPathIn(tree, cat.external_id);
              if (!path) return null;
              return (
                <li key={cat.id}>
                  <Link
                    href={localePath(locale, `/catalog/${path.join("/")}`)}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-border bg-card px-4 text-sm text-foreground transition-colors hover:border-input"
                  >
                    {cat.name}
                    <span className="text-xs text-muted-foreground tnum">{cat.products_count}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      {phone && (
        <p className="flex flex-wrap items-center justify-center gap-2 text-sm text-muted-foreground">
          {t("search.callUs")}
          <a
            href={`tel:${phone}`}
            className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-foreground hover:underline"
          >
            <Phone aria-hidden className="size-4" />
            <span className="tnum">{formatPhone(phone)}</span>
          </a>
        </p>
      )}
    </div>
  );
}
