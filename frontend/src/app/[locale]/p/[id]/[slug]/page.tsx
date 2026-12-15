import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";

import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { BuyPanel } from "@/components/product/buy-panel";
import { IdentityPanel } from "@/components/product/identity-panel";
import { ProductGallery } from "@/components/product/product-gallery";
import { RelatedProducts } from "@/components/product/related-products";
import { SectionNav, type SectionNavItem } from "@/components/product/section-nav";
import { SpecsTable } from "@/components/product/specs-table";
import { groupFilledSpecs } from "@/components/product/spec-values";
import { TrackView } from "@/components/product/track-view";
import { VariantSwitcher } from "@/components/product/variant-switcher";
import { DeliveryCalculator } from "@/components/delivery/delivery-calculator";
import { api } from "@/lib/api";
import { getT } from "@/i18n/dictionary";
import {
  localeHreflang,
  localePath,
  locales,
  localeToApiLang,
  type Locale,
} from "@/i18n/config";

import {
  productJsonLd,
  productMetaDescription,
  productPath,
  serializeJsonLd,
} from "./product-seo";

type Params = Promise<{ locale: Locale; id: string; slug: string }>;

/** ISR: ADR-023 — `revalidateTag('product:{id}:{lang}')` після синку + TTL як самозагоєння. */
export const revalidate = 1800;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { locale, id } = await params;
  const product = await api.getProduct(Number(id), localeToApiLang[locale]);
  if (!product) return {};

  const description = productMetaDescription(product, locale);
  /**
   * ⚠️ Канонікал — по СПРАВЖНЬОМУ slug з API, а не по тому, що в URL. Раніше брався slug
   * з адреси, і /p/343/zzz оголошував канонічним САМОГО СЕБЕ. Тепер чужий slug ще й
   * редіректиться 308 (layout.tsx), а канонікал лишається правильним за будь-яких умов.
   */
  const canonical = productPath(locale, product);

  return {
    title: product.seo_title || product.name,
    description,
    alternates: {
      canonical,
      // hreflang саме цього товару в обох мовах (slug мовонезалежний — той самий у uk/ru).
      languages: Object.fromEntries(
        locales.map((l) => [localeHreflang[l], productPath(l, product)]),
      ),
    },
    openGraph: {
      type: "website",
      url: canonical,
      title: product.name,
      description,
      locale: localeHreflang[locale].replace("-", "_"),
      images: product.main_image_url ? [product.main_image_url] : undefined,
    },
  };
}

export default async function ProductPage({ params }: { params: Params }) {
  const { locale, id } = await params;
  const t = getT(locale);
  const lang = localeToApiLang[locale];

  const product = await api.getProduct(Number(id), lang);
  if (!product) notFound();

  /**
   * ДВА РІЗНІ БЛОКИ, А НЕ ОДИН З ФОЛБЕКОМ (вимога замовника).
   *
   * Раніше «З цим товаром купують» підмінявся товарами тієї ж категорії, коли RelatedGroup
   * порожня, — і заголовок брехав: під «купують разом» лежали конкуренти тієї ж моделі.
   *
   *   crossSell — ЛИШЕ те, що контент-менеджер завів руками (RelatedGroup). Немає — блока немає.
   *   similar   — автопідбір по категорії. Це те, що блок робив і досі, але тепер під чесною
   *               назвою «Схожі товари» і показується завжди.
   *
   * Порядок на сторінці: «З цим товаром купують» → «Схожі товари».
   */
  const crossSell = await api.getRelatedProducts(product.id, lang);

  const crossSellIds = new Set(crossSell.map((p) => p.id));
  const similar = (
    await api.getCatalog(
      // ⚠️ Беремо з запасом: із видачі відсіюється сам товар + усі, що вже стоять
      //    у «купують разом», інакше та сама модель світиться двічі поспіль.
      { category: product.category.external_id, page_size: 16, sort: "popular" },
      lang,
    )
  ).items
    .filter((p) => p.id !== product.id && !crossSellIds.has(p.id))
    .slice(0, 8);

  /**
   * Кнопка «← Назад до <категорія>».
   *
   * ⚠️ Саме ПОСИЛАННЯ В КАТЕГОРІЮ, а не `router.back()`. Історія браузера порожня, коли на
   * картку зайшли напряму — з реклами, пошуковика, месенджера чи збереженого посилання, —
   * і `back()` у такому разі або нікуди не веде, або викидає з сайту зовсім. Посилання
   * працює завжди й веде туди, куди людина насправді хоче: у список схожих товарів.
   *
   * Хлібні крихти лишаються (SEO + повний шлях), але вони text-xs, приглушені й на вузькому
   * екрані переносяться в 2–3 рядки — як навігаційна кнопка не читаються.
   */
  const parent = product.breadcrumbs.at(-1);
  const backHref = parent
    ? localePath(locale, `/catalog/${product.breadcrumbs.map((x) => x.slug).join("/")}`)
    : localePath(locale, "/catalog");

  /**
   * Пункти бару навігації над фото («Сайт §4»).
   *
   * ⚠️ СПИСОК ЗБИРАЄТЬСЯ ПО ФАКТУ НАЯВНОСТІ СЕКЦІЙ, а не фіксований. «З цим товаром
   * купують» існує лише коли контент-менеджер завів RelatedGroup, «Схожі товари» — коли
   * у категорії є що показати. Пункт, що веде в неіснуючу секцію, — це клік у нікуди:
   * той самий клас поломки, що вже ловили з кнопкою без onClick. Той самий принцип, що
   * й на головній: порожня добірка → блоку немає, отже й пункту немає.
   *
   * Порядок пунктів = порядок секцій у DOM, інакше скрол-спай стрибав би назад.
   *
   * ⚠️ ПІДПИСИ ПУНКТІВ — КОРОТКІ `nav*`, А НЕ ЗАГОЛОВКИ САМИХ СЕКЦІЙ (правка замовника).
   * Пункти брали ті самі рядки, що й <h2> під ними: «Характеристики і опис», «З цим
   * товаром купують», «Схожі товари». На телефоні чотири такі підписи — це смуга ~700 px
   * при екрані 360, тобто половина бару за краєм і два свайпи, щоб дочитати. Заголовок
   * секції може бути довгим — він стоїть сам на рядку; пункт навігації мусить читатись
   * з одного погляду. Тому в словнику окремі короткі ключі, а <h2> лишаються повними.
   */
  // Та сама перевірка, що всередині <SpecsTable>: рядки «Немає даних» не рахуються. Немає
  // ні характеристик, ні опису — блоку немає, отже й пункту навігації на нього.
  const hasSpecs = groupFilledSpecs(product.specs).length > 0;
  const hasDescription = product.description.trim().length > 0;

  const sectionNavItems: SectionNavItem[] = [
    { id: "product-main", label: t("product.navMain") },
    ...(hasSpecs || hasDescription
      ? [
          {
            id: "product-specs",
            label: hasSpecs ? t("product.navSpecs") : t("product.navDescription"),
          },
        ]
      : []),
    ...(crossSell.length > 0
      ? [{ id: "product-related", label: t("product.navRelated") }]
      : []),
    ...(similar.length > 0 ? [{ id: "product-similar", label: t("product.navSimilar") }] : []),
  ];

  return (
    /* ⚠️ gap-6, А НЕ gap-10. Правка замовника «відстань між плитками трохи завелика,
       порівняно з прикладом» — 40 px між кожним блоком давали на телефоні півекрана
       порожнечі до першого фото (крихти → заголовок → бар розділів → фото, і між
       кожною парою по 40 px). 24 px читаються так само як окремі блоки, але перший
       екран нарешті показує товар, а не повітря. */
    <div className="container-complex flex flex-col gap-6 py-6">
      {/* ⚠️ Нуль пікселів: записує id у localStorage для блоку «Ви переглядали» на головній.
          Сама сторінка лишається серверною (RSC) — це найдорожча сторінка сайту для SEO,
          і робити її клієнтською заради одного запису було б безглуздо. */}
      <TrackView id={product.id} />

      {/* JSON-LD: Product + BreadcrumbList. Лише реальні дані — див. product-seo.ts. */}
      {productJsonLd(product, locale).map((data) => (
        <script
          key={data["@type"]}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
        />
      ))}

      <div className="flex flex-col gap-2">
        <Link
          href={backHref}
          className="flex w-fit items-center gap-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeft aria-hidden className="size-4" />
          {parent ? t("nav.backTo", { category: parent.name }) : t("nav.back")}
        </Link>

        <Breadcrumbs
          locale={locale}
          items={[
            ...product.breadcrumbs.map((c, i) => ({
              label: c.name,
              href: localePath(
                locale,
                `/catalog/${product.breadcrumbs.slice(0, i + 1).map((x) => x.slug).join("/")}`,
              ),
            })),
            { label: product.name },
          ]}
        />
      </div>

      {/**
       * ⚠️ ЗАГОЛОВОК І БАР РОЗДІЛІВ ЖИВУТЬ ВСЕРЕДИНІ ЦІЄЇ СІТКИ, і це не косметика.
       *
       * Правка замовника: на ПК повну назву з моделлю перенести ВНИЗ, у праву колонку
       * («не просто продублювати бренд»), а на телефоні лишити зверху, як зараз. Це два
       * різні МІСЦЯ для одного й того самого <h1>.
       *
       * Спокуса — відрендерити заголовок двічі з `lg:hidden` / `hidden lg:block`. Так
       * робити не можна: у DOM тоді два <h1> з однаковим текстом (мінус для SEO), а на
       * ПК той, що видно, для скрінрідера — не заголовок сторінки, бо справжній прихований
       * через display:none і в дерево доступності не потрапляє взагалі.
       *
       * Тому <h1> ОДИН, а переносить його сітка:
       *   мобільний (одна колонка) — порядок = порядок у DOM: бар → заголовок → фото → плитки;
       *   lg — явні координати: бар на всю ширину (рядок 1), фото зліва на рядки 2–3,
       *        заголовок у правій колонці над плитками (рядок 2), плитки під ним (рядок 3).
       * Рядок 3 — 1fr: він тягнеться, тому висоту колонки задає фото, а не навпаки.
       *
       * ⚠️ БАР ІДЕ В РОЗМІТЦІ ПЕРЕД <h1>, І ЦЕ ЙОГО МОБІЛЬНА ПОЗИЦІЯ (правка замовника,
       * референс — картка zhuk.ua на телефоні: крихти → бар → назва → фото). На lg від
       * порядку в DOM не залежить нічого: там і бар, і заголовок стоять на своїх явних
       * координатах у сітці, тож десктоп від цієї перестановки не змінюється.
       *
       * ⚠️ scroll-mt-* — поправка на липку шапку для бару розділів. Без неї заголовок
       * секції під'їжджає ПІД шапку і людина бачить обрізаний блок. Числа не однакові, бо
       * шапка різна: на мобільному живий лише основний рядок, на lg додаються синя смуга
       * (48 px) і рядок розділів. Правити ці значення треба РАЗОМ із висотою шапки в
       * components/layout/header.tsx.
       */}
      <div
        id="product-main"
        className="grid scroll-mt-28 gap-3 lg:scroll-mt-52 lg:grid-cols-2 lg:grid-rows-[auto_auto_auto_1fr] lg:gap-4 lg:gap-x-8"
      >
        {/* ── Бар розділів — НАД ФОТО, як просив замовник («Сайт §4») ──────
            Свідомо НЕ липкий: шапка сайту вже займає 144 px і липне сама, другий липкий
            рядок під нею з'їв би ще ~50 px висоти на КОЖНОМУ екрані картки. */}
        <SectionNav items={sectionNavItems} className="lg:col-span-2 lg:row-start-1" />

        <h1 className="text-h1 text-foreground lg:col-start-2 lg:row-start-2">{product.name}</h1>

        {/* ── «Що це за прилад»: виробник, модель, артикул, наявність ──────────
         *
         * ⚠️ НА ТЕЛЕФОНІ — РЯДОК НАД ФОТО, НА ПК — ПЛИТКА В ПРАВІЙ КОЛОНЦІ. Тому блок
         * винесено з правої колонки в саму сітку: інакше ці два місця не поєднати.
         *
         * Причина — прохання замовника «щоб на телефоні було видно і назву, і ціну».
         * Плитка на 120 px стояла МІЖ фото і ціною, тобто відсувала ціну ще нижче за
         * екран. Тим самим рядком над фото вона займає ~20 px і не стоїть на дорозі;
         * саме так і на референсі (zhuk.ua: назва → «В наявності · Артикул» → фото).
         */}
        <IdentityPanel
          product={product}
          locale={locale}
          className="lg:col-start-2 lg:row-start-3"
        />

        <ProductGallery
          images={product.images}
          name={product.name}
          className="lg:col-start-1 lg:row-span-3 lg:row-start-2"
        />

        {/* min-w-0 — щоб широкий вміст усередині (нативний <select> з відділеннями НП
            брав ширину від найдовшого пункту) не розсовував колонку й сторінку. */}
        <div className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-start-4">
          {/* Перемикачі варіантів — узагальнені: кнопки АБО кружечки. */}
          {product.variant_groups.map((group) => (
            <VariantSwitcher
              key={group.id}
              group={group}
              currentProductId={product.id}
            />
          ))}

          {/* Плитка «скільки і як купити»: ціна, бейджі, кнопки. */}
          <BuyPanel product={product} />

          <DeliveryCalculator product={product} />
        </div>
      </div>

      {/* ── «Характеристики | Опис» — жорсткий формат замовника ─────── */}
      {(hasSpecs || hasDescription) && (
        <div id="product-specs" className="scroll-mt-28 lg:scroll-mt-52">
          <SpecsTable specs={product.specs} description={product.description} />
        </div>
      )}

      {crossSell.length > 0 && (
        <div id="product-related" className="scroll-mt-28 lg:scroll-mt-52">
          <RelatedProducts title={t("product.related")} products={crossSell} />
        </div>
      )}

      {similar.length > 0 && (
        <div id="product-similar" className="scroll-mt-28 lg:scroll-mt-52">
          <RelatedProducts title={t("product.similar")} products={similar} />
        </div>
      )}
    </div>
  );
}
