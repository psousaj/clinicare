/**
 * Modelos prontos de anamnese (ADR 0030): ponto de partida que a clínica copia e edita. Não são diagnóstico nem
 * orientação de conduta, e o profissional responsável precisa revisar antes de usar.
 *
 * `description` é para quem escolhe o modelo. A descrição do formulário é lida pelo paciente no link público:
 * não copie esta para lá.
 */
import type { AnamnesisAlertRule, AnamnesisField, AnamnesisSchema } from './anamnesis-alerts';

export type AnamnesisTemplate = { id: string; title: string; description: string; validityMonths: number; schema: AnamnesisSchema };

type Question = {
  name: string;
  field: AnamnesisField;
  required?: boolean;
  /** Só aparece quando a pergunta `name` (anterior) tiver essa resposta. */
  when?: { name: string; equals: boolean | string };
};
type Section = { id: string; title: string; description?: string; questions: Question[] };

const alert = (rule?: AnamnesisAlertRule) => (rule ? { 'x-alert': rule } : {});
const yesNo = (name: string, title: string, label?: string): Question => ({ name, required: true, field: { title, 'x-kind': 'boolean', type: 'boolean', ...alert(label ? { when: [true], label } : undefined) } });
const text = (name: string, title: string, kind: 'text' | 'longtext' = 'text'): Question => ({ name, field: { title, 'x-kind': kind, type: 'string' } });
const choice = (name: string, title: string, options: string[], rule?: AnamnesisAlertRule): Question => ({ name, field: { title, 'x-kind': 'choice', type: 'string', enum: options, ...alert(rule) } });
const multi = (name: string, title: string, options: string[], rule?: AnamnesisAlertRule): Question => ({ name, field: { title, 'x-kind': 'multi', type: 'array', uniqueItems: true, items: { type: 'string', enum: options }, ...alert(rule) } });
const scale = (name: string, title: string, rule?: AnamnesisAlertRule): Question => ({ name, field: { title, 'x-kind': 'scale', type: 'integer', minimum: 0, maximum: 10, ...alert(rule) } });
/** Pergunta de sim/não seguida do detalhe, que só aparece com "Sim". */
const detailed = (name: string, title: string, detail: string, label?: string): Question[] => [
  yesNo(name, title, label),
  { ...text(`${name}_qual`, detail), when: { name, equals: true } },
];

const AUTOIMMUNE = 'Doença autoimune (lúpus, vitiligo, psoríase etc.)';
const CONDITIONS = ['Diabetes', 'Pressão alta', 'Problema no coração', 'Problema na tireoide', 'Problema nos rins ou no fígado', AUTOIMMUNE, 'Epilepsia ou convulsões', 'Problema de coagulação do sangue', 'Câncer (atual ou anterior)', 'Nenhum destes'];

const health = (...extra: Question[]): Section => ({
  id: 'saude',
  title: 'Sua saúde',
  questions: [
    multi('condicoes', 'Marque o que você tem ou já teve', CONDITIONS, { when: CONDITIONS.filter((option) => option !== 'Nenhum destes' && option !== 'Problema na tireoide'), label: 'Condição de saúde' }),
    ...detailed('medicamentos', 'Usa algum remédio com frequência?', 'Qual remédio?'),
    yesNo('anticoagulante', 'Toma remédio que afina o sangue (anticoagulante ou AAS)?', 'Anticoagulante'),
    ...detailed('alergia', 'Tem alergia a algum remédio, anestésico, cosmético, alimento ou látex?', 'A quê?', 'Alergia'),
    ...extra,
  ],
});

const moment = (...extra: Question[]): Section => ({
  id: 'momento',
  title: 'Seu momento atual',
  questions: [
    yesNo('gestante', 'Está grávida ou acha que pode estar?', 'Gestante'),
    yesNo('amamentando', 'Está amamentando?', 'Amamentando'),
    ...extra,
  ],
});

const keloid = () => yesNo('queloide', 'Suas cicatrizes costumam ficar altas e grossas (queloide)?', 'Queloide');
const herpes = () => yesNo('herpes', 'Tem ou já teve herpes, na boca ou em outra parte do corpo?', 'Herpes');
const pacemaker = () => yesNo('marcapasso', 'Usa marca-passo ou outro aparelho eletrônico dentro do corpo?', 'Marca-passo');
const isotretinoin = () => yesNo('isotretinoina', 'Tomou isotretinoína (remédio para acne, como Roacutan) nos últimos 12 meses?', 'Isotretinoína');
const recentSun = () => yesNo('sol', 'Tomou sol forte, fez bronzeamento ou usou autobronzeador nos últimos 30 dias?', 'Sol recente');
const photosensitive = () => choice('fotossensivel', 'Toma algum remédio que deixa a pele sensível ao sol (por exemplo, alguns antibióticos)?', ['Sim', 'Não', 'Não sei'], { when: ['Sim', 'Não sei'], label: 'Sensibilidade ao sol' });
const badReaction = () => detailed('reacao', 'Já teve alguma reação ruim em um tratamento estético?', 'O que aconteceu?', 'Reação anterior');

function schemaOf(sections: Section[]): AnamnesisSchema {
  const questions = sections.flatMap((section) => section.questions.map((question) => ({ ...question, section: section.id })));
  // O editor trata o que vem depois do último `_` como sufixo único do campo.
  const keys = new Map(questions.map((question, index) => [question.name, `${question.name}_${index.toString(36).padStart(4, '0')}`]));
  const properties = Object.fromEntries(questions.map(({ name, field, when, section }) => [
    keys.get(name)!,
    { ...field, 'x-section': section, ...(when ? { 'x-visibleWhen': { field: keys.get(when.name)!, equals: when.equals } } : {}) },
  ]));
  return {
    type: 'object',
    properties,
    required: questions.filter((question) => question.required).map((question) => keys.get(question.name)!),
    'x-propertyOrder': Object.keys(properties),
    'x-sections': sections.map(({ questions: _questions, ...section }) => section),
  };
}

const REVIEW = 'Ponto de partida: o profissional responsável precisa revisar antes de usar.';

export const ANAMNESIS_TEMPLATES: AnamnesisTemplate[] = [
  {
    id: 'facial',
    title: 'Anamnese facial',
    description: `Perguntas para limpeza de pele, peeling e outros cuidados no rosto. ${REVIEW}`,
    validityMonths: 12,
    schema: schemaOf([
      {
        id: 'objetivo',
        title: 'O que você procura',
        questions: [
          { ...text('objetivo', 'O que você gostaria de cuidar no rosto?', 'longtext'), required: true },
          choice('tipo_pele', 'Como você sente a sua pele?', ['Normal', 'Seca', 'Oleosa', 'Mista', 'Sensível', 'Não sei']),
        ],
      },
      health(keloid(), herpes(), pacemaker()),
      moment(),
      {
        id: 'pele',
        title: 'Cuidados com a pele',
        questions: [
          yesNo('protetor', 'Usa protetor solar todos os dias?'),
          ...detailed('acidos', 'Usa ácido ou clareador na pele?', 'Qual?', 'Ácido na pele'),
          isotretinoin(),
          recentSun(),
          yesNo('irritacao', 'Está com ferida, irritação ou acne inflamada no rosto agora?', 'Pele irritada'),
          ...detailed('procedimento', 'Fez algum procedimento no rosto nos últimos 6 meses?', 'Qual e quando?'),
          ...badReaction(),
        ],
      },
    ]),
  },
  {
    id: 'corporal',
    title: 'Anamnese corporal',
    description: `Perguntas para massagens, drenagem e tratamentos com aparelhos no corpo. ${REVIEW}`,
    validityMonths: 12,
    schema: schemaOf([
      {
        id: 'objetivo',
        title: 'O que você procura',
        questions: [
          { ...text('objetivo', 'O que você gostaria de cuidar no corpo?', 'longtext'), required: true },
          multi('regioes', 'Em quais regiões?', ['Abdômen', 'Flancos', 'Costas', 'Braços', 'Coxas', 'Glúteos', 'Outra']),
        ],
      },
      health(
        yesNo('trombose', 'Tem varizes, problema de circulação ou já teve trombose?', 'Circulação ou trombose'),
        pacemaker(),
        ...detailed('metal', 'Tem prótese, placa, pino, DIU ou outro implante no corpo?', 'O que é e onde fica?', 'Implante'),
        yesNo('hernia', 'Tem alguma hérnia?', 'Hérnia'),
        keloid(),
      ),
      moment(
        yesNo('parto', 'Teve parto nos últimos 12 meses?', 'Parto recente'),
        ...detailed('cirurgia', 'Fez alguma cirurgia nos últimos 12 meses?', 'Qual e quando?', 'Cirurgia recente'),
      ),
      {
        id: 'rotina',
        title: 'Sua rotina',
        questions: [
          choice('atividade', 'Com que frequência faz atividade física?', ['Não faço', '1 ou 2 vezes por semana', '3 vezes por semana ou mais']),
          choice('agua', 'Quanta água costuma beber por dia?', ['Menos de 1 litro', 'De 1 a 2 litros', 'Mais de 2 litros']),
          yesNo('fuma', 'Fuma?'),
        ],
      },
    ]),
  },
  {
    id: 'laser-depilacao',
    title: 'Anamnese de laser e depilação',
    description: `Perguntas para depilação a laser, luz pulsada e outros tratamentos com luz. ${REVIEW}`,
    validityMonths: 6,
    schema: schemaOf([
      {
        id: 'pelos',
        title: 'Área e pelos',
        questions: [
          { ...multi('areas', 'Onde você quer fazer?', ['Rosto', 'Axilas', 'Virilha', 'Pernas', 'Braços', 'Costas', 'Peito ou barriga', 'Outra']), required: true },
          multi('metodo', 'Como tira os pelos hoje?', ['Lâmina', 'Cera', 'Pinça', 'Creme depilatório', 'Já fiz laser ou luz pulsada', 'Não tiro']),
          yesNo('arrancou', 'Arrancou os pelos da área (cera ou pinça) nos últimos 30 dias?', 'Pelos arrancados'),
          yesNo('tatuagem', 'Há tatuagem, maquiagem definitiva ou pinta na área?', 'Tatuagem ou pinta na área'),
        ],
      },
      {
        id: 'pele',
        title: 'Pele e sol',
        questions: [
          choice('reacao_sol', 'Quando toma sol sem proteção, o que costuma acontecer com a sua pele?', ['Sempre queima e não bronzeia', 'Queima e bronzeia pouco', 'Queima pouco e bronzeia', 'Quase não queima e bronzeia muito', 'Não queima']),
          recentSun(),
          ...detailed('acidos', 'Usa ácido ou clareador na área?', 'Qual?', 'Ácido na pele'),
          isotretinoin(),
          photosensitive(),
          keloid(),
          herpes(),
          ...badReaction(),
        ],
      },
      health(
        pacemaker(),
        yesNo('hormonal', 'Tem ovário policístico ou outra alteração hormonal?'),
      ),
      moment(),
    ]),
  },
  {
    id: 'injetaveis',
    title: 'Anamnese de injetáveis (toxina e preenchedores)',
    description: `Perguntas para toxina botulínica e preenchimentos. ${REVIEW}`,
    validityMonths: 6,
    schema: schemaOf([
      {
        id: 'objetivo',
        title: 'O que você procura',
        questions: [
          { ...text('objetivo', 'O que você gostaria de melhorar?', 'longtext'), required: true },
          ...detailed('toxina', 'Já aplicou toxina botulínica (botox)?', 'Quando foi a última vez?'),
          ...detailed('preenchimento', 'Já fez preenchimento?', 'Onde, quando e com qual produto, se souber?'),
          choice('definitivo', 'Tem algum preenchimento definitivo, como PMMA ou silicone?', ['Sim', 'Não', 'Não sei'], { when: ['Sim', 'Não sei'], label: 'Preenchimento definitivo' }),
          ...badReaction(),
          scale('agulha', 'De 0 a 10, quanto você tem medo de agulha?', { min: 7, label: 'Medo de agulha' }),
        ],
      },
      health(
        yesNo('neuromuscular', 'Tem alguma doença dos músculos ou dos nervos, como miastenia?', 'Doença dos músculos ou nervos'),
        keloid(),
        herpes(),
      ),
      moment(
        yesNo('antibiotico', 'Está tomando antibiótico?', 'Antibiótico'),
        yesNo('antiinflamatorio', 'Tomou anti-inflamatório, ômega 3, vitamina E ou ginkgo nos últimos 7 dias?', 'Anti-inflamatório ou suplemento'),
        yesNo('infeccao', 'Está com ferida, infecção ou acne inflamada na área a tratar?', 'Lesão na área'),
        yesNo('dentista', 'Foi ao dentista nos últimos 15 dias ou tem consulta marcada para os próximos 15?', 'Dentista'),
        yesNo('vacina', 'Tomou alguma vacina nos últimos 30 dias?', 'Vacina recente'),
      ),
    ]),
  },
];
