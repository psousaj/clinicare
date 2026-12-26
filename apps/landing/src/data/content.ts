export const plans = [
  {
    name: 'Free',
    price: 'Grátis',
    summary: 'Organiza a base da clínica.',
    includes: null,
    items: ['Cadastro, busca e histórico de pacientes', 'Agenda e atendimentos avulsos', 'Procedimentos avulsos', 'Anamnese preenchida na clínica', 'Pagamentos de cada sessão', 'Importação de modelos de contrato em DOCX'],
  },
  {
    name: 'Standard',
    price: 'Plano pago',
    summary: 'Para vender tratamentos e acompanhar cada paciente.',
    includes: 'Tudo do Free, mais:',
    items: ['Acompanhamentos, combos e planos clínicos', 'Agenda das sessões de acompanhamento', 'Anamnese por link', 'Fotos dos atendimentos e campos personalizados', 'Contratos gerados com os dados do paciente', 'Assinatura eletrônica pelo celular', 'Financeiro consolidado e pendências de documentos'],
  },
  {
    name: 'Pró',
    price: 'Plano pago',
    summary: 'Para clínicas que fazem eventos e querem mais relacionamento.',
    includes: 'Tudo do Standard, mais:',
    items: ['Eventos com procedimentos e inscrições', 'Indicadores de relacionamento por paciente', 'Assinaturas externas GOV.BR', 'Confirmação de presença enviada automaticamente pelo WhatsApp da clínica'],
  },
] as const;

export const faq = [
  { q: 'O que preciso para começar?', a: 'Criar a conta e confirmar o e-mail. Em seguida, o cadastro da clínica pede nome, CNPJ, endereço e telefone.' },
  { q: 'Os dados da minha clínica ficam misturados com os de outras?', a: 'Não. Cada clínica é isolada das demais: ninguém de fora acessa seus pacientes, atendimentos ou documentos.' },
  { q: 'Quantas pessoas podem usar a mesma clínica?', a: 'Hoje cada clínica tem uma conta de administrador, que também pode ser a profissional que atende. Equipe com várias contas ainda não está disponível.' },
  { q: 'Serve para fisioterapia e dermatologia?', a: 'O foco atual é a estética. Fisioterapia e dermatologia são reconhecidas como áreas da clínica, mas seus fluxos próprios ainda não estão prontos.' },
  { q: 'E se eu sair de um plano pago?', a: 'A clínica volta ao Free e o que já foi registrado continua lá. Os recursos dos planos pagos ficam indisponíveis até uma nova ativação.' },
] as const;
