const trim = (value: string) => value.replace(/\/+$/, '');

/** URL pública do app (apps/web). Em produção é outro domínio, definido em build. */
export const appUrl = trim(
  import.meta.env.PUBLIC_APP_URL ||
    (import.meta.env.PROD ? 'https://clinicareapp.pinheirodev.com.br' : 'http://localhost:5173'),
);

export const urls = {
  signup: `${appUrl}/cadastro`,
  login: `${appUrl}/login`,
};
