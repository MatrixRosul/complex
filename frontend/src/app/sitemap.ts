import type { MetadataRoute } from "next";

import { localeHreflang, localePath, locales, localeToApiLang, type Locale } from "@/i18n/config";
import { api } from "@/lib/api";
import type { CategoryOut } from "@/lib/api/types";

/**
 * sitemap.xml — повний перелік сторінок, які МАЮТЬ бути в пошуку.
 *
 * ⚠️ Навіщо, якщо бот і так ходить по посиланнях: у robots.txt ми закрили все з
 * query-рядком (фасети плодять нескінченні дублі), а разом з ними — і пагінацію.
 * Без карти бот побачив би лише першу сторінку кожної категорії й жодного товару
 * з другої. Карта віддає всі картки напряму, рівно по одному URL на товар.
 *
 * ⚠️ Дві мови — РІВНОПРАВНІ сторінки, а не дублі. Тому кожен запис іде з `alternates`
 * (той самий hreflang, що й у layout.tsx). Інакше Google сам вибрав би «головну»
 * мовну версію, і це могла б виявитись російська.
 */

/** Карта перебудовується раз на добу: товари змінюються синком, а не щохвилини. */
export const revalidate = 86400;

/** Стеля проходу по каталогу: 30 × 96 ≈ 2880 товарів. Захист від нескінченного циклу. */
const MAX_PAGES = 30;
const PAGE_SIZE = 96;

type Entry = MetadataRoute.Sitemap[number];

function base(): string {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3001";
}

/**
 * Один запис одразу з мовними альтернативами.
 *
 * `path` — шлях БЕЗ локалі («/catalog/kholodylnyky»), локаль додає `localePath`.
 */
function entry(
  locale: Locale,
  path: string,
  opts: { priority: number; changeFrequency: Entry["changeFrequency"] },
): Entry {
  return {
    url: `${base()}${localePath(locale, path)}`,
    lastModified: new Date(),
    changeFrequency: opts.changeFrequency,
    priority: opts.priority,
    alternates: {
      languages: Object.fromEntries(
        locales.map((l) => [localeHreflang[l], `${base()}${localePath(l, path)}`]),
      ),
    },
  };
}

/** Дерево категорій → шляхи виду «/catalog/vbudovana/dukhovi-shafy». */
function categoryPaths(tree: CategoryOut[], prefix: string[] = []): string[] {
  const paths: string[] = [];

  for (const category of tree) {
    const segments = [...prefix, category.slug];
    paths.push(`/catalog/${segments.join("/")}`);

    // CategoryOut у дереві несе дітей — рекурсія йде вглиб на всі рівні.
    if (category.children?.length) paths.push(...categoryPaths(category.children, segments));
  }

  return paths;
}

/** Усі картки товарів однієї мови: ходимо сторінками, поки бекенд їх віддає. */
async function productPaths(locale: Locale): Promise<string[]> {
  const lang = localeToApiLang[locale];
  const paths: string[] = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = await api.getCatalog({ page, page_size: PAGE_SIZE }, lang);

    for (const product of data.items) {
      paths.push(`/p/${product.id}/${product.slug}`);
    }

    if (page >= data.pages || data.items.length === 0) break;
  }

  return paths;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: Entry[] = [];

  for (const locale of locales) {
    const lang = localeToApiLang[locale];

    // Головна й вузлові сторінки.
    entries.push(entry(locale, "/", { priority: 1, changeFrequency: "daily" }));
    entries.push(entry(locale, "/catalog", { priority: 0.9, changeFrequency: "daily" }));

    // ⚠️ Кожен блок окремо в try: порожні новини або впалий роут CMS не мають
    // забирати з карти весь каталог — без товарів вона марна, без новин ні.
    try {
      const tree = await api.getCategoryTree(lang);
      for (const path of categoryPaths(tree)) {
        entries.push(entry(locale, path, { priority: 0.8, changeFrequency: "daily" }));
      }
    } catch {
      // Дерево недоступне — лишаємо карту без категорій, але з рештою.
    }

    try {
      for (const path of await productPaths(locale)) {
        entries.push(entry(locale, path, { priority: 0.7, changeFrequency: "weekly" }));
      }
    } catch {
      // Те саме: карта без товарів краща за 500 на /sitemap.xml.
    }

    try {
      const posts = await api.getNews(lang);
      if (posts.length > 0) {
        entries.push(entry(locale, "/news", { priority: 0.5, changeFrequency: "weekly" }));
        for (const post of posts) {
          entries.push(entry(locale, `/news/${post.slug}`, {
            priority: 0.4,
            changeFrequency: "monthly",
          }));
        }
      }
    } catch {
      // Новини — необов'язковий блок.
    }

    try {
      // Статичні сторінки («Доставка й оплата», «Контакти») беремо з меню: окремого
      // списку в контракті API немає, а меню будується саме з них (див. getMenuItems).
      const menu = await api.getMenuItems(lang);
      for (const item of menu) {
        if (!item.url.includes("/page/")) continue;
        const slug = item.url.split("/page/")[1]?.replace(/\/$/, "");
        if (slug) {
          entries.push(entry(locale, `/page/${slug}`, {
            priority: 0.3,
            changeFrequency: "monthly",
          }));
        }
      }
    } catch {
      // Меню порожнє або недоступне.
    }
  }

  return entries;
}
