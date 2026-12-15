import { cache } from "react";
import { unstable_cache } from "next/cache";

import { api } from "@/lib/api";
import { safe } from "@/lib/api/safe";
import { PAGE_MENU_BLOCK } from "@/lib/site";
import type { ApiLang } from "@/lib/api/types";

export type NavLink = { key: string; title: string; url: string };

export type InfoNav = {
  /** «Інформація»: пункти меню з блоку info + «Новини», якщо є хоч одна новина. */
  info: NavLink[];
  /** «Покупцям»: пункти меню з блоку buyers + наявні статичні сторінки для покупця. */
  buyers: NavLink[];
  /** Чи показувати «Новини» (сам заголовок пункту — зі словника, тут лише прапорець). */
  hasNews: boolean;
};

/**
 * Склад колонок «Інформація» / «Покупцям» — спільний для футера й бургер-меню.
 *
 * ⚠️ НАВІЩО ОКРЕМО, якщо `getMenuItems` уже має фолбек на статичні сторінки. Фолбек
 *    вмикається лише тоді, коли меню ПОРОЖНЄ ЦІЛКОМ. На проді в ньому два пункти — обидва
 *    в зоні «header» (верхня смуга), тож фолбек мовчав, а блоки info/buyers лишались
 *    порожніми: колонка «Покупцям» у футері без жодного посилання, а в бургері — пусті
 *    панелі. Тому сторінки з PAGE_MENU_BLOCK добираємо тут ПО БЛОКАХ.
 *
 * ⚠️ Посилання ставимо лише на сторінки, які РЕАЛЬНО Є: кожну перевіряємо через
 *    getStaticPage (404 → null → пункт не з'являється). Тобто about/contacts/credit,
 *    яких у CMS поки немає, не стануть битими посиланнями — а щойно контент-менеджер
 *    їх заведе, з'являться самі. Назва — з CMS, а не вигадана тут.
 *
 * ⚠️ `unstable_cache` НАВКОЛО ВСЬОГО, а не лише кеш окремих fetch'ів. Next кладе в Data
 *    Cache тільки відповіді 200 — 404 на відсутню сторінку НЕ кешується, тобто без цієї
 *    обгортки кожен рендер динамічної сторінки (кошик, пошук) ходив би на бекенд за
 *    about/contacts/credit наново. Тут кешується вже готовий результат разом із «немає».
 *    Теги ті самі, що в http.ts, — збереження сторінки/меню/новини в адмінці його скидає.
 *    Усередині — БЕЗ safe(): якщо бекенд моргнув, функція кидає, і unstable_cache НЕ
 *    запам'ятовує порожнечу на 6 годин; фолбек `safe()` стоїть уже зовні кешу.
 *
 * ⚠️ «Новини» — лише коли є хоч одна новина: інакше пункт вів на «Новин поки немає».
 *
 * `cache()` — футер і хедер у тому ж рендері рахують це один раз (ключ — лише мова).
 */
export const getInfoNav = cache(
  (lang: ApiLang): Promise<InfoNav> =>
    safe(cachedInfoNav(lang), { info: [], buyers: [], hasNews: false }),
);

const cachedInfoNav = unstable_cache(
  async (lang: ApiLang): Promise<InfoNav> => buildInfoNav(lang),
  ["layout-info-nav"],
  {
    revalidate: 21600,
    tags: ["pages:uk", "pages:ru", "menu:uk", "menu:ru", "news:uk", "news:ru"],
  },
);

async function buildInfoNav(lang: ApiLang): Promise<InfoNav> {
  const slugs = Object.keys(PAGE_MENU_BLOCK);

  const [menuItems, pages, news] = await Promise.all([
    api.getMenuItems(lang),
    // 404 → null (nullOn404 у getStaticPage), будь-яка інша помилка — кидає.
    Promise.all(slugs.map((slug) => api.getStaticPage(slug, lang))),
    api.getNews(lang),
  ]);

  const build = (block: string): NavLink[] => {
    const links: NavLink[] = menuItems
      .filter((m) => m.block === block && Boolean(m.url))
      .map((m) => ({ key: `menu-${m.id}`, title: m.title, url: m.url }));
    const taken = new Set(links.map((l) => l.url));

    slugs.forEach((slug, i) => {
      const page = pages[i];
      const url = `/page/${slug}`;
      if (!page || PAGE_MENU_BLOCK[slug] !== block || taken.has(url)) return;
      links.push({ key: `page-${slug}`, title: page.title, url });
    });

    return links;
  };

  return { info: build("info"), buyers: build("buyers"), hasNews: news.length > 0 };
}
