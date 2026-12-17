import { notFound, redirect } from "next/navigation";

import { api } from "@/lib/api";
import { localePath, toApiLang } from "@/i18n/config";

/**
 * Коротке посилання за АРТИКУЛОМ: /uk/sku/2400845 → /uk/p/{id}/{slug}.
 *
 * Навіщо: бот замовника складає клієнтам пропозиції з таблиці наявності, а в таблиці є
 * лише артикул. Внутрішній id сайту звідти не дізнатись.
 *
 * ⚠️ НЕ через пошук: пошук ховає товари без наявності, а їхня картка існує. Перша версія
 *    йшла через /search і 150 таких артикулів вели на порожню видачу.
 * ⚠️ 307, а не 308: товар можуть сховати — кешувати редірект назавжди не можна.
 *    Немає товару на сайті (прихований / невідомий артикул) → пошук з цим артикулом.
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

  const hit = await api.getProductBySku(sku).catch(() => null);
  if (hit) redirect(localePath(lang, `/p/${hit.id}/${hit.slug}`));

  redirect(localePath(lang, `/search?q=${encodeURIComponent(sku)}`));
}
