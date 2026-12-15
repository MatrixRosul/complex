import { getT } from "@/i18n/dictionary";
import { localePath, type Locale } from "@/i18n/config";
import { formatPrice } from "@/lib/format";
import type { Availability, ProductDetail } from "@/lib/api/types";

/**
 * SEO картки товару: meta description і JSON-LD (Product + BreadcrumbList).
 *
 * ⚠️ ЖОДНОГО ВИГАДАНОГО ФАКТУ. Тут немає aggregateRating/review (відгуків у системі нема),
 * гарантії без warranty_months, «безкоштовної доставки» тощо. Кожне поле — з API, а
 * порожнє поле просто не потрапляє в розмітку. Google за фальшиву розмітку знімає
 * rich results з усього сайту, а не з однієї сторінки.
 */

export function siteUrl(): string {
  // Те саме джерело, що metadataBase у app/[locale]/layout.tsx і sitemap.ts.
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3001").replace(/\/$/, "");
}

/** Відносний шлях (/media/…, /uk/p/…) → абсолютний; абсолютний лишається як є. */
function absolute(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `${siteUrl()}${url.startsWith("/") ? "" : "/"}${url}`;
}

export function productPath(locale: Locale, product: Pick<ProductDetail, "id" | "slug">): string {
  return localePath(locale, `/p/${product.id}/${product.slug}`);
}

/**
 * Meta description, коли контент-менеджер не заповнив seo_description.
 *
 * «{назва} — {ціна} грн. {наявність}. Доставка Новою Поштою, самовивіз в Ужгороді.»
 * Доставка НП — реальна (чекаут, калькулятор). Самовивіз — ЛИШЕ з прапорцем товару
 * pickup_available; місто — з чекауту («Самовивіз (Ужгород)»). Ціна 0 / порожня — без ціни.
 */
export function productMetaDescription(product: ProductDetail, locale: Locale): string {
  if (product.seo_description.trim()) return product.seo_description.trim();

  const t = getT(locale);
  const hasPrice = Number.parseFloat(product.price) > 0;
  const head = hasPrice
    ? t("product.metaPrice", { name: product.name, price: formatPrice(product.price, locale) })
    : `${product.name}.`;

  const delivery = product.pickup_available
    ? `${t("product.metaDeliveryNP")}, ${t("product.metaPickup")}.`
    : `${t("product.metaDeliveryNP")}.`;

  return `${head} ${t(`availability.${product.availability}`)}. ${delivery}`;
}

const SCHEMA_AVAILABILITY: Record<Availability, string> = {
  in_stock: "https://schema.org/InStock",
  // «Під замовлення» — товар продається, але відвантажується після поставки.
  on_order: "https://schema.org/BackOrder",
  out_of_stock: "https://schema.org/OutOfStock",
};

/**
 * catalog.enums.Condition → schema.org. «Уцінка» (2) свідомо без відповідника: це може
 * бути і новий товар з пошкодженим пакуванням, і подряпаний — вгадувати не беремось.
 */
const SCHEMA_CONDITION: Partial<Record<number, string>> = {
  0: "https://schema.org/NewCondition",
  1: "https://schema.org/RefurbishedCondition",
  3: "https://schema.org/UsedCondition",
};

/** GTIN — лише якщо штрихкод справді схожий на GTIN-8/12/13/14 (самі цифри). */
function gtin(barcode: string): string | undefined {
  const v = barcode.trim();
  return /^(\d{8}|\d{12,14})$/.test(v) ? v : undefined;
}

export function productJsonLd(product: ProductDetail, locale: Locale) {
  const t = getT(locale);
  const url = `${siteUrl()}${productPath(locale, product)}`;

  const images = (
    product.images.length > 0
      ? product.images.map((img) => img.url)
      : product.main_image_url
        ? [product.main_image_url]
        : []
  ).map(absolute);

  const hasPrice = Number.parseFloat(product.price) > 0;

  // undefined-поля JSON.stringify просто викидає — порожніх ключів у розмітці не буде.
  const productLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    url,
    image: images.length > 0 ? images : undefined,
    description: product.short_description.trim() || undefined,
    sku: product.sku || undefined,
    mpn: product.mpn.trim() || undefined,
    gtin: gtin(product.barcode),
    brand: product.brand ? { "@type": "Brand", name: product.brand.name } : undefined,
    category: product.category?.name || undefined,
    offers: hasPrice
      ? {
          "@type": "Offer",
          url,
          price: product.price,
          priceCurrency: "UAH",
          availability: SCHEMA_AVAILABILITY[product.availability],
          itemCondition: SCHEMA_CONDITION[product.condition],
        }
      : undefined,
  };

  const crumbs = [
    { name: t("nav.home"), path: localePath(locale, "/") },
    ...product.breadcrumbs.map((c, i) => ({
      name: c.name,
      path: localePath(
        locale,
        `/catalog/${product.breadcrumbs
          .slice(0, i + 1)
          .map((x) => x.slug)
          .join("/")}`,
      ),
    })),
    { name: product.name, path: productPath(locale, product) },
  ];

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.name,
      item: `${siteUrl()}${c.path}`,
    })),
  };

  return [productLd, breadcrumbLd];
}

/** JSON для <script type="application/ld+json">: `<` екрануємо, щоб назва з «</script>» не рвала тег. */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
