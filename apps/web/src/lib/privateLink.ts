import { useEffect } from 'react';

const tags = [
  { name: 'robots', content: 'noindex, nofollow' },
  { name: 'referrer', content: 'no-referrer' },
];

/** Página cujo endereço carrega um token: fora dos buscadores e sem vazar a URL no `Referer` enquanto estiver aberta. */
export function usePrivateLinkPage() {
  useEffect(() => {
    const added = tags.map((tag) => {
      const meta = document.createElement('meta');
      Object.assign(meta, tag);
      document.head.append(meta);
      return meta;
    });
    return () => { for (const meta of added) meta.remove(); };
  }, []);
}
