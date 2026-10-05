import type { MetadataRoute } from "next";

import { locales } from "@/i18n/config";

/**
 * robots.txt — межі для краулерів.
 *
 * ⚠️ ЩО ТУТ ВИРІШУЄТЬСЯ. Каталог має ФАСЕТНІ фільтри, і кожна комбінація — окремий URL
 * (`?brand=bosch&obiem=300-399&sort=price`). Для бота це нескінченний простір адрес з
 * однаковим вмістом: він обходить мільйон сторінок замість трьохсот товарів. Ми за це
 * платимо запитами CDN і серверним часом, а Google — розмиває вагу по дублях.
 *
 * Тому заборонено ВСЕ з query-рядком. Глибину це не ламає: повний перелік товарів і
 * категорій бот бере з sitemap.xml, а не блуканням по пагінації.
 */

/** Сторінки-інструменти: без них у пошуку нічого не втрачаємо, а бот туди ходить охоче. */
const PRIVATE_PATHS = ["cart", "checkout", "wishlist", "compare", "search", "order"];

/**
 * Краулери, які НЕ ведуть покупців.
 *
 * SEO-комбайни (Ahrefs, Semrush, Majestic) обходять сайт цілком, щоб продати звіт про
 * нього третім особам; агрегатори для навчання моделей (GPTBot, CCBot, ClaudeBot,
 * Bytespider) — щоб забрати контент. Ні ті, ні ті не дають ні показів, ні переходів,
 * але навантаження створюють як справжній пошуковик.
 *
 * ⚠️ Це РІШЕННЯ, а не технічна необхідність: прибрати бота зі списку — один рядок.
 * Google, Bing і решту справжніх пошуковиків це правило не зачіпає.
 */
const UNWANTED_BOTS = [
  "AhrefsBot",
  "SemrushBot",
  "MJ12bot",
  "DotBot",
  "GPTBot",
  "CCBot",
  "ClaudeBot",
  "Bytespider",
  "PetalBot",
];

export default function robots(): MetadataRoute.Robots {
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3001";

  const disallow = [
    // Будь-який query-рядок: фасети, сортування, пагінація, utm-мітки з реклами.
    "/*?",
    // Службові роути самого Next (ревалідація кешу, підказки пошуку).
    "/api/",
    // Інструменти — в обох мовах.
    ...locales.flatMap((locale) => PRIVATE_PATHS.map((path) => `/${locale}/${path}`)),
  ];

  return {
    rules: [
      { userAgent: "*", allow: "/", disallow },
      { userAgent: UNWANTED_BOTS, disallow: "/" },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
