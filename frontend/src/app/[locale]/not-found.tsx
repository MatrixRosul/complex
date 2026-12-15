import type { Metadata } from "next";

import { getT } from "@/i18n/dictionary";
import { defaultLocale, isLocale } from "@/i18n/config";

import { NotFoundContent } from "./not-found-content";

/**
 * 404 усередині локалі — і для `notFound()` зі сторінок (товар, категорія), і для
 * будь-якого невідомого шляху (його ловить [locale]/[...rest]/page.tsx).
 *
 * ⚠️ Сам компонент not-found params не отримує, тому мова береться з I18nProvider у
 * клієнтському NotFoundContent. А generateMetadata params ОТРИМУЄ (Next резолвить
 * метадані not-found по сегменту), тож заголовок вкладки теж локалізований:
 * «Сторінку не знайдено · Complex», а не дефолтний «Complex — …» головної.
 * noindex Next дописує на 404 сам.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return { title: getT(isLocale(locale) ? locale : defaultLocale)("common.notFound") };
}

export default function NotFound() {
  return <NotFoundContent />;
}
