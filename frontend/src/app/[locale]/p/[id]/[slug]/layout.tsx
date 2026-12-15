import { notFound, permanentRedirect } from "next/navigation";

import { api } from "@/lib/api";
import { localePath, toApiLang } from "@/i18n/config";

/**
 * ⚠️ ЦЕЙ LAYOUT ІСНУЄ ЗАРАДИ HTTP-СТАТУСУ 404. Він нічого не малює.
 *
 * ПРОБЛЕМА. `loading.tsx` (сусідній файл) створює Suspense-межу. Next починає СТРІМИТИ
 * відповідь одразу — тобто ВІДПРАВЛЯЄ статус 200 ще до того, як page.tsx дочекався даних.
 * Коли page.tsx потім кличе notFound(), статус змінити вже НЕМОЖЛИВО: у мережу пішов 200,
 * а 404-контент домальовується в тілі. Наслідок — soft-404: сторінка неіснуючого або
 * деактивованого товару віддає 200 OK.
 * Це не косметика: у каталозі 682 товари, з них активні лише 321 — тобто СОТНІ URL, які
 * Google продовжував би тримати в індексі як робочі сторінки.
 *
 * РІШЕННЯ. Layout рендериться ВИЩЕ Suspense-межі, до першого флаша. Перевірку існування
 * товару робимо тут — і notFound() встигає виставити справжній 404. Скелет із loading.tsx
 * при цьому лишається живим для решти сторінки.
 *
 * ⚠️ Другий запит getProduct() тут БЕЗКОШТОВНИЙ: fetch у httpApi мемоїзується Next'ом у
 * межах одного рендера, тож page.tsx дістане цю ж відповідь із кешу, а не піде в мережу.
 */
export default async function ProductLayout({
  children,
  params,
}: LayoutProps<"/[locale]/p/[id]/[slug]">) {
  const { locale, id, slug } = await params;

  // ⚠️ Був каст `locale as Locale` — тобто обіцянка компілятору без жодної перевірки.
  // На не-локалі (боти стукають у шляхи з крапкою, які проходять повз proxy) лукап давав
  // undefined, і запит їхав на бекенд як `?lang=undefined`. Тепер це чесний 404.
  const lang = toApiLang(locale);
  if (!lang) notFound();

  const product = await api.getProduct(Number(id), lang);
  if (!product) notFound();

  /**
   * ⚠️ ЧУЖИЙ SLUG → 308 НА СПРАВЖНІЙ (аудит 05.10.2026). Роут іде по id, slug декоративний,
   * і /uk/p/343/zzz віддавав 200 з канонікалом на САМОГО СЕБЕ — тобто кожен битий лінк
   * плодив повноцінний дубль. Редірект саме тут, з тієї ж причини, що й 404 вище: у
   * page.tsx статус уже пішов би в мережу як 200.
   *
   * decodeURIComponent — slug приходить з URL закодованим; без цього кирилиця/пробіли
   * в slug ніколи б не збіглися й давали нескінченний редірект на самого себе.
   */
  let requested = slug;
  try {
    requested = decodeURIComponent(slug);
  } catch {
    // Битий %-код — точно не справжній slug, редіректимо.
  }
  if (product.slug && requested !== product.slug) {
    permanentRedirect(localePath(lang, `/p/${product.id}/${product.slug}`));
  }

  return children;
}
