/**
 * Política de privacidade, termos de uso e textos de consentimento (ADR 0023). Única fonte: o web, a API e o site
 * das clínicas leem daqui.
 *
 * Mudou o que os textos dizem depois de publicados? Acrescente uma versão em `LEGAL_VERSIONS`: cada consentimento
 * guarda a versão que foi apresentada. Os textos precisam de revisão jurídica antes de publicar.
 */

export const LEGAL_VERSIONS = ['2026-12-24', '2026-12-26', '2026-12-27'] as const;
/** A versão vigente, que as telas enviam com o consentimento. */
export const LEGAL_VERSION: string = LEGAL_VERSIONS[LEGAL_VERSIONS.length - 1]!;
export const isLegalVersion = (value: unknown): value is string => (LEGAL_VERSIONS as readonly unknown[]).includes(value);

const PROVISIONAL = '[PROVISÓRIO]';
/** Valor de exemplo, rotulado onde quer que apareça. Não é dado real. */
const provisional = (example: string) => `${example} ${PROVISIONAL}`;

/**
 * Identificação da Clínicare, a operadora. Fica só aqui: para publicar, troque cada `provisional(...)` pelo dado real.
 * A clínica, controladora dos dados do paciente, se identifica pelo cadastro dela (`ClinicIdentification`).
 */
export const LEGAL_COMPANY: Record<'legalName' | 'cnpj' | 'privacyEmail' | 'forumCity' | 'hosting' | 'backupRetention', string> = {
  legalName: 'Clinicare Gestão de Clínicas',
  cnpj: '62.424.617/0001-91',
  privacyEmail: 'jose@pinheirodev.com.br',
  forumCity: 'Juazeiro do Norte/CE',
  hosting: 'OVHcloud, no Canadá',
  /** Em quanto tempo a cópia de segurança que ainda tem os dados de uma clínica apagada deixa de existir. */
  backupRetention: '30 dias',
};

const COMPANY_FIELDS: Record<keyof typeof LEGAL_COMPANY, string> = {
  legalName: 'razão social',
  cnpj: 'CNPJ',
  privacyEmail: 'e-mail do contato de privacidade',
  forumCity: 'cidade do foro',
  hosting: 'provedor e país da hospedagem da aplicação e do banco de dados',
  backupRetention: 'prazo de eliminação das cópias de segurança',
};

/**
 * A revisão jurídica aprovada em 2026-12-26 não cobre a versão 2026-12-27 (RG, endereço, estado civil e profissão do
 * paciente para os contratos). Volte para `true` depois da nova revisão. Mudou um texto? Volte para `false` até nova
 * revisão.
 */
export const LEGAL_REVIEWED: boolean = false;

/** O que ainda é provisório e impede publicar. O fechamento da versão exige a lista vazia (`bun run legal:check`). */
export function legalPendencies(): string[] {
  const missing = (Object.keys(COMPANY_FIELDS) as Array<keyof typeof LEGAL_COMPANY>)
    .filter((field) => LEGAL_COMPANY[field].includes(PROVISIONAL))
    .map((field) => COMPANY_FIELDS[field]);
  return LEGAL_REVIEWED ? missing : [...missing, 'revisão jurídica dos textos'];
}

/** O que o cadastro da clínica tem para identificá-la ao paciente. O que ela não preencheu não vem. */
export type ClinicIdentification = { name: string; cnpj?: string; address?: string; phone?: string };

const cnpjText = (value: string) => value.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
const phoneText = (value: string) => value.replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');

/** `Clínica Bela, CNPJ …, endereço: …, telefone …`, só com o que existe. */
export const clinicIdentificationText = (clinic: ClinicIdentification) => [
  clinic.name,
  clinic.cnpj && `CNPJ ${cnpjText(clinic.cnpj)}`,
  clinic.address && `endereço: ${clinic.address}`,
  clinic.phone && `telefone ${phoneText(clinic.phone)}`,
].filter(Boolean).join(', ');

/** A regra de saída de uma clínica (ADR 0027), igual na política e nos termos. */
const CLINIC_EXIT = `Quando uma clínica deixa o serviço, o acesso, o site e os links são desativados. Entregamos a ela uma cópia dos dados e, depois de pelo menos 60 dias e da confirmação do recebimento, apagamos os dados e os arquivos do sistema. Clínica sem pacientes nem contatos cadastrados pode ser apagada depois dos 60 dias sem essa cópia e essa confirmação. Cópias de segurança são eliminadas em até ${LEGAL_COMPANY.backupRetention}. Guardamos apenas o registro do encerramento, sem dados de pacientes, e o endereço do site que a clínica publicou, que fica reservado e não volta a ser usado.`;

export const LEGAL_PATHS = { privacy: '/privacidade', terms: '/termos' } as const;

/**
 * A política no contexto de uma clínica. `clinic` é o endereço do site dela ou o id, o mesmo valor que
 * `GET /public/clinics/:clinic/identification` recebe.
 */
export const privacyPath = (clinic?: string) => (clinic ? `${LEGAL_PATHS.privacy}?clinica=${encodeURIComponent(clinic)}` : LEGAL_PATHS.privacy);

export type LegalSection = { heading: string; paragraphs?: string[]; items?: string[] };
export type LegalDocument = { title: string; version: string; introduction: string; sections: LegalSection[] };

/** Com `clinic`, a política nomeia a controladora pelos dados do cadastro dela; sem, é o texto geral. */
export const privacyPolicy = (clinic?: ClinicIdentification): LegalDocument => ({
  title: 'Política de Privacidade',
  version: LEGAL_VERSION,
  introduction: 'Esta política explica como os dados pessoais são tratados no Clínicare, um sistema de gestão para clínicas de estética. Ela vale para as equipes das clínicas, para os pacientes atendidos por elas e para quem preenche um formulário em uma página publicada pelo sistema.',
  sections: [
    {
      heading: 'Quem responde pelos dados',
      paragraphs: [
        `O Clínicare é fornecido por ${LEGAL_COMPANY.legalName}, CNPJ ${LEGAL_COMPANY.cnpj}.`,
        clinic
          ? `A controladora dos dados de pacientes e de interessados é a clínica que atende você: ${clinicIdentificationText(clinic)}.`
          : 'Dados de pacientes e de interessados: a clínica que atende você é a controladora, identificada no formulário ou no site em que os dados são pedidos.',
        'É a clínica que decide o que registrar, para quê e por quanto tempo. O Clínicare é o operador: guarda e processa esses dados em nome dela e segundo as instruções dela.',
        'Dados de quem usa o sistema pela clínica (conta, acesso e plano contratado): o Clínicare é o controlador.',
      ],
    },
    {
      heading: 'Quais dados são tratados',
      items: [
        'De quem usa o sistema: nome, e-mail, senha (guardada apenas como resumo criptográfico), foto, registro profissional e assinatura, além do endereço IP e do navegador de cada sessão.',
        'Da clínica: nome, CNPJ, endereço, telefone, logotipo, chave Pix e dados do plano contratado.',
        'De pacientes, registrados pela clínica ou informados por você: nome, telefone, e-mail, CPF, data de nascimento e observações; agendamentos, atendimentos, pacotes contratados, registros de pagamento e documentos.',
        'RG, endereço, estado civil e profissão do paciente, quando informados: servem para identificá-lo nos contratos. Preenchê-los no cadastro é opcional; um contrato da clínica que use algum deles só é gerado com ele preenchido.',
        'Dados de saúde, que são dados pessoais sensíveis: respostas de anamnese, evolução clínica, problemas, alergias e medicamentos em uso, fotos de atendimento e mapas de aplicação.',
        'Assinatura eletrônica de documentos: a imagem da assinatura, a data e a hora, o endereço IP e características do aparelho usado, como prova de quem assinou.',
        'Formulário de interesse no site de uma clínica: nome, telefone, procedimento de interesse e mensagem.',
        'Registro de consentimento: o que foi autorizado, a versão do texto apresentado e a hora. Esse registro não guarda o endereço IP.',
      ],
      paragraphs: ['O Clínicare não processa cartões nem movimenta dinheiro: os pagamentos são apenas registrados pela clínica.'],
    },
    {
      heading: 'Para que os dados são usados e com que base legal',
      paragraphs: [
        'As bases legais abaixo são as da Lei Geral de Proteção de Dados (Lei nº 13.709/2018, LGPD). Nos dados de pacientes, quem define a base de cada tratamento é a clínica.',
        'Os dados não são vendidos nem usados para publicidade de terceiros.',
      ],
      items: [
        'Prestar o serviço à clínica e administrar a conta: execução de contrato (art. 7º, V).',
        'Agendar, atender, cobrar e emitir documentos: execução de contrato ou de procedimentos preliminares a pedido do titular (art. 7º, V).',
        'Avaliar e cuidar da saúde do paciente: consentimento específico (art. 11, I) ou tutela da saúde em procedimento realizado por profissionais de saúde (art. 11, II, "f").',
        'Cumprir obrigações fiscais, sanitárias e de guarda de documentos: obrigação legal (art. 7º, II, e art. 11, II, "a").',
        'Comprovar contratos e assinaturas e defender direitos: exercício regular de direitos (art. 7º, VI, e art. 11, II, "d").',
        'Proteger o sistema contra fraude e abuso: legítimo interesse (art. 7º, IX).',
        'Responder a quem preencheu o formulário do site de uma clínica: consentimento (art. 7º, I).',
      ],
    },
    {
      heading: 'Com quem os dados são compartilhados',
      paragraphs: [
        'Além da própria clínica e das pessoas da equipe que ela autoriza, usamos fornecedores que tratam dados para o funcionamento do serviço, listados abaixo.',
        'Alguns desses fornecedores podem tratar dados fora do Brasil, em transferência internacional regida pelo art. 33 da LGPD.',
        'As mensagens por WhatsApp saem do número da própria clínica: enviadas à mão por ela ou, quando ela conecta o WhatsApp ao Clínicare, automaticamente pelo sistema. O conteúdo das conversas não é guardado no Clínicare. Quando você assina um documento pelo gov.br, é você quem leva o arquivo ao serviço do governo.',
        'Dados também podem ser fornecidos a autoridades quando a lei ou uma ordem válida exigir.',
      ],
      items: [
        'Cloudflare: armazenamento dos arquivos (fotos, documentos e imagens) e a rede por onde o tráfego chega ao sistema.',
        'WhatsApp (Meta): entrega as mensagens enviadas pela clínica e, para isso, recebe o número de telefone e o texto de cada uma.',
        'Resend: envio dos e-mails do sistema, como confirmação de conta, redefinição de senha, convite para a equipe e avisos sobre o plano.',
        `Hospedagem da aplicação e do banco de dados: ${LEGAL_COMPANY.hosting}.`,
      ],
    },
    {
      heading: 'Como os dados são protegidos',
      items: [
        'Cada clínica acessa apenas os próprios dados, e cada pessoa da equipe, o que o papel dela permite.',
        'Telefone, e-mail, CPF, RG, endereço, estado civil, profissão, observações, respostas de anamnese, evolução clínica e anotações de atendimento são guardados cifrados.',
        'Fotos e documentos de pacientes ficam em armazenamento privado.',
        'Os links enviados a pacientes são individuais e têm prazo, e o código deles é guardado apenas como resumo criptográfico.',
        'Ações sensíveis ficam registradas em uma trilha de auditoria.',
      ],
      paragraphs: ['Nenhum sistema é imune a falhas. Em um incidente de segurança que possa trazer risco ou dano relevante, a clínica é avisada, e a comunicação aos titulares e à Autoridade Nacional de Proteção de Dados (ANPD) segue a lei.'],
    },
    {
      heading: 'Por quanto tempo os dados são guardados',
      paragraphs: [
        'Dados clínicos, financeiros, contratuais e de atendimento não são apagados automaticamente por prazo: ficam guardados enquanto a clínica usar o serviço.',
        'A clínica pode arquivar o cadastro de um paciente, que sai das operações do dia a dia e mantém o histórico.',
        `${CLINIC_EXIT} A guarda do prontuário pelo prazo legal cabe à clínica.`,
      ],
    },
    {
      heading: 'Cookies',
      paragraphs: ['O sistema usa o cookie necessário para manter você conectado. Não há cookies de publicidade nem de medição de audiência.'],
    },
    {
      heading: 'Seus direitos',
      paragraphs: [
        clinic
          ? `Se você é paciente, fale primeiro com a ${clinic.name}, que é a controladora dos seus dados${clinic.phone ? `, pelo telefone ${phoneText(clinic.phone)}` : ''}. O sistema permite a ela exportar os seus dados em um arquivo.`
          : 'Se você é paciente, fale primeiro com a clínica, que é a controladora dos seus dados. O sistema permite a ela exportar os seus dados em um arquivo.',
        'Alguns dados precisam ser mantidos mesmo depois de um pedido de eliminação, quando a lei exige ou para a defesa de direitos.',
        'Retirar o consentimento vale daí em diante: não desfaz o que foi feito antes.',
      ],
      items: [
        'Confirmar se há tratamento e acessar os seus dados.',
        'Corrigir dados incompletos, inexatos ou desatualizados.',
        'Pedir a anonimização, o bloqueio ou a eliminação do que for desnecessário, excessivo ou tratado em desacordo com a lei.',
        'Pedir a portabilidade dos dados.',
        'Saber com quem os dados foram compartilhados.',
        'Retirar o consentimento e se opor a um tratamento.',
        'Apresentar reclamação à ANPD.',
      ],
    },
    {
      heading: 'Crianças e adolescentes',
      paragraphs: ['O cadastro e o atendimento de crianças e adolescentes dependem do consentimento e do acompanhamento de um dos pais ou do responsável legal, o que cabe à clínica garantir.'],
    },
    {
      heading: 'Contato e mudanças nesta política',
      paragraphs: [
        ...(clinic ? [`Sobre os dados registrados pela clínica: ${clinicIdentificationText(clinic)}.`] : []),
        `Sobre o Clínicare: ${LEGAL_COMPANY.privacyEmail}.`,
        'Quando esta política mudar, a nova versão terá outra data. Cada consentimento registrado guarda a versão que foi apresentada.',
      ],
    },
  ],
});

export const PRIVACY_POLICY: LegalDocument = privacyPolicy();

export const TERMS_OF_USE: LegalDocument = {
  title: 'Termos de Uso',
  version: LEGAL_VERSION,
  introduction: `Estes termos regem o uso do Clínicare, fornecido por ${LEGAL_COMPANY.legalName}, CNPJ ${LEGAL_COMPANY.cnpj}, por clínicas de estética e pelas pessoas que trabalham nelas. Ao criar uma conta ou usar o sistema, você concorda com eles em seu nome e, quando for o caso, em nome da clínica que representa.`,
  sections: [
    {
      heading: 'O serviço',
      paragraphs: ['O Clínicare é um sistema de gestão para clínicas de estética: agenda, cadastro e prontuário de pacientes, documentos e assinaturas, registro de pagamentos, financeiro e contatos. Os recursos disponíveis variam conforme o plano.'],
    },
    {
      heading: 'Conta e acesso',
      items: [
        'Os dados informados no cadastro devem ser verdadeiros e mantidos atualizados.',
        'O acesso é pessoal: não compartilhe senhas.',
        'A clínica decide quem da equipe tem acesso, com qual papel, e retira o acesso de quem saiu.',
        'Avise-nos se suspeitar de acesso indevido.',
      ],
    },
    {
      heading: 'Responsabilidades da clínica',
      paragraphs: ['A clínica é a controladora dos dados dos pacientes e responde pelo que registra e pelo uso que faz do sistema. Cabe a ela:'],
      items: [
        'Ter base legal para cada tratamento, informar os pacientes e registrar apenas o necessário.',
        'Definir e revisar o conteúdo clínico, os contratos, os formulários e as mensagens que usa, inclusive os modelos oferecidos pelo sistema.',
        'Atuar com profissionais habilitados e cumprir as normas sanitárias e dos conselhos profissionais.',
        'Atender os pedidos dos titulares sobre os dados deles.',
        'Obter o consentimento dos pais ou do responsável legal para atender menores de idade.',
      ],
    },
    {
      heading: 'Responsabilidades do Clínicare',
      items: [
        'Tratar os dados de pacientes como operador, para prestar o serviço e segundo as instruções da clínica.',
        'Adotar medidas de segurança adequadas e usar os fornecedores descritos na Política de Privacidade.',
        'Avisar a clínica sobre incidentes de segurança que afetem os dados dela.',
        'Apoiar a clínica no atendimento aos pedidos dos titulares.',
      ],
    },
    {
      heading: 'O que o serviço não faz',
      items: [
        'Não presta orientação médica, jurídica ou contábil.',
        'Não processa cartões nem transfere dinheiro. Ele registra pagamentos e gera a cobrança Pix com a chave da própria clínica; conferir se o valor entrou cabe à clínica.',
        'A assinatura eletrônica registra evidências de quem assinou. Avaliar se ela é adequada a cada documento cabe à clínica.',
      ],
    },
    {
      heading: 'Planos e preço',
      paragraphs: ['Há plano gratuito e planos pagos. O preço e as condições são informados antes da contratação. Mudar de plano libera ou bloqueia recursos; o que já foi registrado não é apagado por isso.'],
    },
    {
      heading: 'Uso permitido',
      items: [
        'Não use o sistema para fins ilícitos nem envie conteúdo que viole direitos de terceiros.',
        'Não tente acessar dados de outra clínica nem contornar os controles de acesso.',
        'Não sobrecarregue nem teste a segurança do serviço sem autorização por escrito.',
        'Não revenda o acesso.',
      ],
    },
    {
      heading: 'Disponibilidade e mudanças no serviço',
      paragraphs: ['Trabalhamos para manter o serviço disponível, mas pode haver interrupções para manutenção ou por falhas, inclusive de fornecedores. Os recursos podem mudar com o tempo.'],
    },
    {
      heading: 'Suspensão e encerramento',
      paragraphs: [
        'A clínica pode deixar de usar o serviço quando quiser. O acesso pode ser suspenso em caso de descumprimento destes termos ou de falta de pagamento.',
        'Enquanto tiver acesso, a clínica pode exportar os dados de cada paciente pelo sistema.',
        `${CLINIC_EXIT} Fora essa exceção, sem a confirmação do recebimento nada é apagado: os dados seguem bloqueados e guardados.`,
        'Enquanto o apagamento não começar, e ele não começa antes dos 60 dias, a clínica pode pedir para voltar, com os dados como estavam.',
        'Cabe à clínica guardar a cópia recebida e cumprir o prazo legal de guarda do prontuário.',
      ],
    },
    {
      heading: 'Responsabilidade',
      paragraphs: ['Cada parte responde pelos danos que causar, nos limites da lei. O Clínicare não responde por decisões clínicas, pelo conteúdo registrado pela clínica nem por falhas de serviços que não controla, sem prejuízo do que a lei não permite afastar.'],
    },
    {
      heading: 'Mudanças nestes termos e foro',
      paragraphs: [
        'Quando estes termos mudarem, a nova versão terá outra data.',
        `Aplica-se a lei brasileira. Fica eleito o foro da comarca de ${LEGAL_COMPANY.forumCity}, salvo quando a lei determinar outro.`,
      ],
    },
  ],
};

/** Onde o consentimento é pedido. `quote` é o aceite de orçamento, gravado no próprio orçamento. */
export type ConsentContext = 'site' | 'anamnesis' | 'appointment_confirmation' | 'quote';

const CONSENT_TEXTS: Record<ConsentContext, (clinic: string) => string> = {
  site: (clinic) => `Autorizo ${clinic} a guardar os dados deste formulário e a usá-los para falar comigo sobre este interesse. Posso pedir que sejam apagados.`,
  anamnesis: (clinic) => `Autorizo ${clinic} a coletar e usar minhas respostas, inclusive o que eu preencher antes de enviar e as informações sobre a minha saúde, para avaliar e realizar o meu atendimento.`,
  appointment_confirmation: (clinic) => `Autorizo ${clinic} a registrar a confirmação da minha presença neste horário.`,
  quote: (clinic) => `Autorizo ${clinic} a registrar o aceite deste orçamento e a usar os meus dados para o atendimento.`,
};

/** A frase ao lado da caixa, sempre desmarcada. Depois dela vem `PRIVACY_NOTICE`. */
export const consentText = (context: ConsentContext, clinicName: string) => CONSENT_TEXTS[context](clinicName.trim() || 'a clínica');

/** "Li a Política de Privacidade.", com o nome da política como link para `privacyPath(clinica)`. */
export const PRIVACY_NOTICE = { before: 'Li a ', label: PRIVACY_POLICY.title, after: '.' } as const;
