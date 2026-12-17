import { notFound, redirect } from "next/navigation";

import { api } from "@/lib/api";
import { localePath, toApiLang } from "@/i18n/config";

/**
 * Коротке посилання за АРТИКУЛОМ: /uk/sku/2400845 → /uk/p/{id}/{slug}.
 *
 * Навіщо: бот замовника складає клієнтам пропозиції з таблиці наявності, а в таблиці є
 * лише артикул. Внутрішній id сайту звідти не дізнатись, тож без цього роуту боту треба
 * було б окремо шукати id через API.
 *
 * ⚠️ 307, а не 308: товар можуть сховати або злити з іншим — кешувати редірект назавжди не
 *    можна. Нема товару на сайті (прихований / невідомий артикул) → сторінка пошуку з цим
 *    артикулом: клієнт з посилання бота бачить «нічого не знайдено» і пошук, а не голий 404.
 * ⚠️ Збіг артикула ТОЧНИЙ: пошук нечіткий (trigram), і «2400845» не має відкрити «2400854».
 */
export const revalidate = 300;

export default async function SkuRedirect({ params }: PageProps<"/[locale]/sku/[sku]">) {
  const { locale, sku: raw } = await params;
  const lang = toApiLang(locale);
  if (!lang) notFound();

  let sku = raw;
  try {
    sku = decodeURIComponent(raw).trim();
  } catch {
    notFound();
  }
  if (!sku || sku.length > 64) notFound();

  const found = await api.getCatalog({ q: sku, page_size: 24 }, lang).catch(() => null);
  const hit = found?.items.find((p) => p.sku.toLowerCase() === sku.toLowerCase());
  if (hit) redirect(localePath(lang, `/p/${hit.id}/${hit.slug}`));

  redirect(localePath(lang, `/search?q=${encodeURIComponent(sku)}`));
}
