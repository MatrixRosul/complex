"use client";

import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { useLocale, useT } from "@/i18n/provider";
import { localePath } from "@/i18n/config";
import { cn } from "@/lib/utils";

/**
 * Тіло 404. Клієнтський — заради мови: not-found.tsx не отримує params, а контекст
 * I18nProvider (його ставить [locale]/layout.tsx) тут уже є. Тож /ru/… отримує
 * російську 404 і посилання на /ru, а не дефолтну українську.
 */
export function NotFoundContent() {
  const t = useT();
  const locale = useLocale();

  return (
    <div className="container-complex flex flex-col items-center gap-4 py-24 text-center">
      <p className="text-display text-muted-foreground tnum">404</p>
      <h1 className="text-h1 text-foreground">{t("common.notFound")}</h1>
      <p className="text-sm text-muted-foreground">{t("common.notFoundHint")}</p>

      <Link href={localePath(locale)} className={cn(buttonVariants({ size: "xl" }), "mt-4")}>
        {t("common.goHome")}
      </Link>
    </div>
  );
}
