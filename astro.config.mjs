// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { getDirectory, lastModByPath } from './src/data/directory.ts';

/** @type {Map<string, Date> | undefined} */
let lastMods;

const LOCALES = ['en', 'fr'];

/**
 * Astro reports every route in directory form (/privacy/), but `format:
 * 'preserve'` below writes flat files, so /privacy/ is a 404 and
 * /privacy.html is the real URL. Only the locale homepages are true
 * directories. The same conversion lives in src/layouts/Base.astro for the
 * canonical and og:url tags; both have to agree or the sitemap advertises
 * pages that do not resolve.
 */
const toPublicUrl = (url) => {
  const { pathname, origin } = new URL(url);
  // Normalise first: the sitemap reports '/fr' where Astro.url reports '/fr/'.
  const path = pathname.replace(/\/$/, '');
  const isLocaleRoot = path === '' || LOCALES.some((loc) => path === `/${loc}`);
  return isLocaleRoot ? `${origin}${path}/` : `${origin}${path}.html`;
};

// https://astro.build/config
export default defineConfig({
  site: 'https://nextfour.app',
  integrations: [
    sitemap({
      // The app hand-off pages do nothing without the code or id their link
      // carries (and club-claim and open are noindex), so they stay out of the sitemap.
      filter: (page) => !/\/(book|claim|club-claim|join|open)\/?$/.test(new URL(page).pathname),
      // Directory pages carry the newest check date they show as lastmod, so a
      // re-check tells Google which pages changed. Other pages carry none.
      serialize: async (item) => {
        const url = toPublicUrl(item.url);
        lastMods ??= lastModByPath(await getDirectory());
        const d = lastMods.get(new URL(url).pathname);
        return d ? { ...item, url, lastmod: d.toISOString().slice(0, 10) } : { ...item, url };
      },
    }),
  ],
  // 'preserve' keeps each route's on-disk shape: index pages stay as
  // index.html (so / and /fr/ work), while the legal routes emit flat files
  // (privacy.html, fr/privacy.html, ...). This preserves the existing public
  // URLs already submitted to the App Store / Play Store and linked across the
  // site, and gives the per-locale homepages clean /fr/ URLs.
  build: { format: 'preserve' },
  i18n: {
    defaultLocale: 'en',
    locales: ['en', 'fr'],
    routing: {
      // English keeps the bare URLs (/privacy.html); other locales are
      // prefixed (/fr/privacy.html).
      prefixDefaultLocale: false,
    },
  },
});
