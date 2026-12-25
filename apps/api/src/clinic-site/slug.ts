/** Endereço do site da clínica (`/c/:slug`): formato, nomes reservados e sugestão a partir do nome. Puro. */
export const SITE_SLUG_LIMITS = { min: 3, max: 40 } as const;

const FORMAT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Rotas do sistema e nomes que se passariam pela plataforma ou pelo suporte. */
export const RESERVED_SITE_SLUGS: ReadonlySet<string> = new Set([
  // Rotas do app, da API e do servidor
  'api', 'app', 'assets', 'public', 'publico', 'static', 'site', 'sites', 'site-fonts', 'health', 'status', 'www', 'mail', 'email', 'ftp', 'cdn',
  'agenda', 'anamnese', 'anamneses', 'assinatura', 'assinaturas', 'assinar', 'cadastro', 'cadastrar', 'combos', 'configuracoes', 'confirmar', 'contratos',
  'convite', 'crm', 'dashboard', 'documentos', 'equipe', 'esqueci-senha', 'eventos', 'financeiro', 'formulario', 'formularios-anamnese', 'onboarding',
  'pacientes', 'painel', 'planos', 'planos-saas', 'procedimentos', 'redefinir-senha', 'recibo', 'relatorios', 'mensagens',
  // Conta e acesso
  'auth', 'login', 'logout', 'entrar', 'sair', 'signin', 'signup', 'register', 'conta', 'senha',
  // Marca, suporte e institucional
  'admin', 'administrador', 'administracao', 'root', 'sistema', 'plataforma', 'oficial', 'suporte', 'support', 'ajuda', 'help', 'contato', 'atendimento',
  'blog', 'docs', 'termos', 'privacidade', 'seguranca', 'lgpd', 'pagamento', 'pagamentos', 'cobranca', 'pix',
  // Genéricos
  'clinica', 'clinicas', 'teste', 'demo', 'exemplo', 'novo', 'null', 'undefined',
]);

/** A marca não entra em nenhuma posição do endereço, para o site de um cliente não parecer da plataforma. */
const BRAND = /clinicare/;

export type SlugProblem = 'invalid' | 'reserved';

export function slugProblem(slug: string): SlugProblem | null {
  if (slug.length < SITE_SLUG_LIMITS.min || slug.length > SITE_SLUG_LIMITS.max || !FORMAT.test(slug)) return 'invalid';
  return RESERVED_SITE_SLUGS.has(slug) || BRAND.test(slug.replaceAll('-', '')) ? 'reserved' : null;
}

const trimHyphens = (value: string) => value.replace(/^-+|-+$/g, '');
const slugify = (value: string) => trimHyphens(value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-'));

/**
 * Sugestões em ordem de preferência: o nome sem acento e, depois, com número. Todas passam em `slugProblem`;
 * quem chama escolhe a primeira que estiver livre.
 */
export function slugCandidates(clinicName: string, count = 20): string[] {
  let base = trimHyphens(slugify(clinicName).slice(0, SITE_SLUG_LIMITS.max));
  if (BRAND.test(base.replaceAll('-', ''))) base = '';
  if (slugProblem(base)) base = trimHyphens(`clinica-${base}`.slice(0, SITE_SLUG_LIMITS.max));
  return Array.from({ length: count }, (_, index) => {
    if (!index) return base;
    const suffix = `-${index + 1}`;
    return `${trimHyphens(base.slice(0, SITE_SLUG_LIMITS.max - suffix.length))}${suffix}`;
  }).filter((candidate) => !slugProblem(candidate));
}
