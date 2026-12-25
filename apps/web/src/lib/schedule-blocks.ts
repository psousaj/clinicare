// Bloqueios da agenda (ADR 0020): tempo reservado sem paciente. Editar ou apagar vale para todas as datas da série.
import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { api, ApiError } from './api';
import { civil } from './finance';
import { useApiMutation } from './queries';

const BLOCKS = ['schedule-blocks'] as const;
export const BLOCK_TITLE_LIMIT = 120;
/** O dia inteiro, em minutos: o fim 1440 é a meia-noite que fecha o dia. */
const DAY_MINUTES = 1440;

const blockSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  /** `null`: a clínica toda. */
  professionalUserId: z.string().nullable(),
  professionalName: z.string().nullable(),
  startsOn: z.string(),
  endsOn: z.string().nullable(),
  weekdays: z.array(z.number()),
  startMinute: z.number(),
  endMinute: z.number(),
});
const occurrenceSchema = blockSchema.extend({ date: z.string(), startsAt: z.string(), endsAt: z.string() });
const affectedSchema = z.looseObject({
  id: z.string(), patientId: z.string(), patientName: z.string(),
  professionalUserId: z.string().nullable(), professionalName: z.string().nullable(), startsAt: z.string(), endsAt: z.string(),
});
const savedSchema = z.looseObject({ block: blockSchema, affectedAppointments: z.array(affectedSchema) });
export type ScheduleBlock = z.output<typeof blockSchema>;
export type BlockOccurrence = z.output<typeof occurrenceSchema>;
export type AffectedAppointment = z.output<typeof affectedSchema>;

/** As duas datas entram. A API aceita até 62 dias. */
export const scheduleBlocksQuery = ({ from, to }: { from: string; to: string }) => queryOptions({
  queryKey: [...BLOCKS, from, to] as const,
  queryFn: () => api(`/api/schedule-blocks?${new URLSearchParams({ from, to })}`, { schema: z.array(occurrenceSchema), fallbackError: 'Não foi possível carregar os bloqueios.' }),
});

const BLOCK_INVALID = 'SCHEDULE_BLOCK_INVALID';
type BlockInput = Pick<ScheduleBlock, 'title' | 'professionalUserId' | 'startsOn' | 'endsOn' | 'weekdays' | 'startMinute' | 'endMinute'>;
export const useSaveScheduleBlock = () => useApiMutation({
  mutationFn: ({ id, ...body }: BlockInput & { id?: string }) => api(id ? `/api/schedule-blocks/${id}` : '/api/schedule-blocks', { method: id ? 'PUT' : 'POST', body, schema: savedSchema, fallbackError: 'Não foi possível salvar o bloqueio.' }),
  invalidate: [BLOCKS],
  invalidateOnError: [BLOCKS],
  handledErrors: [BLOCK_INVALID],
  success: (_, { id }) => id ? 'Bloqueio atualizado.' : 'Horário bloqueado.',
});
export const useDeleteScheduleBlock = () => useApiMutation({
  mutationFn: (id: string) => api(`/api/schedule-blocks/${id}`, { method: 'DELETE', schema: z.looseObject({ deleted: z.literal(true) }), fallbackError: 'Não foi possível apagar o bloqueio.' }),
  invalidate: [BLOCKS],
  invalidateOnError: [BLOCKS],
  success: 'Bloqueio apagado.',
});

export const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'] as const;
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const minuteOf = (time: string) => { const [hour, minute] = time.split(':').map(Number) as [number, number]; return hour * 60 + minute; };

const isAllDay = ({ startMinute, endMinute }: Pick<ScheduleBlock, 'startMinute' | 'endMinute'>) => startMinute === 0 && endMinute === DAY_MINUTES;
export const blockHours = (block: Pick<ScheduleBlock, 'startMinute' | 'endMinute'>) => isAllDay(block) ? 'o dia inteiro' : `das ${clock(block.startMinute)} às ${clock(block.endMinute)}`;
export const blockOwner = ({ professionalUserId, professionalName }: Pick<ScheduleBlock, 'professionalUserId' | 'professionalName'>) => professionalUserId ? professionalName || 'Profissional fora da equipe' : 'Toda a clínica';
/** Vale em mais de uma data: editar ou apagar mexe em todas. */
export const isSeries = ({ weekdays, startsOn, endsOn }: Pick<ScheduleBlock, 'weekdays' | 'startsOn' | 'endsOn'>) => weekdays.length > 0 || endsOn !== startsOn;

function weekdaysText(weekdays: readonly number[]) {
  const days = [...weekdays].sort((a, b) => a - b);
  if (days.length === 7) return 'Todos os dias';
  if (days.join() === '1,2,3,4,5') return 'Toda semana, de segunda a sexta';
  return `Toda semana: ${new Intl.ListFormat('pt-BR').format(days.map((day) => WEEKDAYS[day]!))}`;
}
/** Quando o bloqueio vale, como se fala. */
export function blockWhen(block: Pick<ScheduleBlock, 'weekdays' | 'startsOn' | 'endsOn' | 'startMinute' | 'endMinute'>) {
  const { weekdays, startsOn, endsOn } = block, hours = blockHours(block);
  if (weekdays.length > 0) return `${weekdaysText(weekdays)}, ${hours}, ${endsOn ? `de ${civil(startsOn)} a ${civil(endsOn)}` : `a partir de ${civil(startsOn)}, sem data para acabar`}`;
  if (endsOn && endsOn !== startsOn) return `Todos os dias de ${civil(startsOn)} a ${civil(endsOn)}, ${hours}`;
  const weekday = WEEKDAYS[weekdayOf(startsOn)]!;
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${civil(startsOn)}, ${hours}`;
}

export type BlockRepeat = 'day' | 'range' | 'weekly';
export type BlockForm = { title: string; professionalUserId: string; repeat: BlockRepeat; startsOn: string; endsOn: string; weekdays: number[]; allDay: boolean; start: string; end: string };
/** Os campos com nome da API, para a recusa dela cair no mesmo lugar da conferência da tela. */
export type BlockErrors = Partial<Record<keyof BlockInput, string>>;

export const newBlockForm = (startsOn: string, professionalUserId: string): BlockForm => ({ title: '', professionalUserId, repeat: 'day', startsOn, endsOn: '', weekdays: [], allDay: false, start: '', end: '' });
export function blockForm(block: ScheduleBlock): BlockForm {
  const repeat = block.weekdays.length > 0 ? 'weekly' : isSeries(block) ? 'range' : 'day', allDay = isAllDay(block);
  return {
    title: block.title, professionalUserId: block.professionalUserId ?? '', repeat, weekdays: block.weekdays,
    startsOn: block.startsOn, endsOn: repeat === 'day' ? '' : block.endsOn ?? '',
    allDay, start: allDay ? '' : clock(block.startMinute), end: allDay ? '' : clock(block.endMinute % DAY_MINUTES),
  };
}
/** O corpo da API, ou o que falta preencher. Fim às 00:00 é a meia-noite que fecha o dia. */
export function readBlockForm({ title, professionalUserId, repeat, startsOn, endsOn, weekdays, allDay, start, end }: BlockForm): { input: BlockInput; errors: null } | { input: null; errors: BlockErrors } {
  const errors: BlockErrors = {};
  const startMinute = allDay ? 0 : start ? minuteOf(start) : null, endMinute = allDay ? DAY_MINUTES : end ? minuteOf(end) || DAY_MINUTES : null;
  if (!title.trim()) errors.title = 'Dê um nome ao bloqueio.';
  if (!startsOn) errors.startsOn = 'Escolha a data.';
  if (repeat === 'range' && !endsOn) errors.endsOn = 'Escolha o último dia.';
  else if (repeat !== 'day' && startsOn && endsOn && endsOn < startsOn) errors.endsOn = 'O último dia não pode ser antes do primeiro.';
  if (repeat === 'weekly' && weekdays.length === 0) errors.weekdays = 'Escolha ao menos um dia da semana.';
  if (startMinute === null) errors.startMinute = 'Informe o horário de início.';
  if (endMinute === null) errors.endMinute = 'Informe o horário de fim.';
  else if (startMinute !== null && endMinute <= startMinute) errors.endMinute = 'O fim precisa ser depois do início.';
  if (Object.keys(errors).length > 0) return { input: null, errors };
  return {
    errors: null,
    input: {
      title: title.trim(), professionalUserId: professionalUserId || null, startsOn, endsOn: repeat === 'day' ? null : endsOn || null,
      weekdays: repeat === 'weekly' ? [...weekdays].sort((a, b) => a - b) : [], startMinute: startMinute!, endMinute: endMinute!,
    },
  };
}
/** O que a API recusou, por campo; `null` se a falha foi outra. */
export function refusedFields(error: unknown): BlockErrors | null {
  if (!(error instanceof ApiError) || error.code !== BLOCK_INVALID) return null;
  return (error.body as { fields?: BlockErrors } | null)?.fields ?? {};
}

/** Os que valem para a agenda escolhida: o da clínica vale para todas, e é o único que alcança quem está sem profissional. */
export const blocksFor = (occurrences: readonly BlockOccurrence[], agenda: string) =>
  agenda === 'all' ? [...occurrences] : occurrences.filter(({ professionalUserId }) => professionalUserId === null || professionalUserId === agenda);

/** Posição no dia, em porcentagem da largura. */
export type PlacedBlock = { block: BlockOccurrence; left: number; width: number };
const overlaps = (one: BlockOccurrence, other: BlockOccurrence) => Date.parse(one.startsAt) < Date.parse(other.endsAt) && Date.parse(other.startsAt) < Date.parse(one.endsAt);
/**
 * O da clínica ocupa o dia de ponta a ponta: mais estreito, pareceria valer só para alguém. Os de profissionais que se
 * cruzam (o almoço de duas pessoas) dividem a largura e, sobre um da clínica, ficam na metade direita, sem tapar o nome.
 */
export function placeBlocks(occurrences: readonly BlockOccurrence[]): PlacedBlock[] {
  const clinic = occurrences.filter(({ professionalUserId }) => professionalUserId === null);
  const own = occurrences.filter(({ professionalUserId }) => professionalUserId !== null).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const groups: { block: BlockOccurrence; lane: number }[][] = [];
  for (const block of own) {
    const last = groups.at(-1), group = last?.some((other) => overlaps(other.block, block)) ? last : [];
    if (group !== last) groups.push(group);
    const taken = group.filter((other) => overlaps(other.block, block)).map(({ lane }) => lane);
    let lane = 0;
    while (taken.includes(lane)) lane++;
    group.push({ block, lane });
  }
  return [
    ...clinic.map((block) => ({ block, left: 0, width: 100 })),
    ...groups.flatMap((group) => {
      const from = group.some(({ block }) => clinic.some((other) => overlaps(other, block))) ? 50 : 0;
      const width = (100 - from) / (Math.max(...group.map(({ lane }) => lane)) + 1);
      return group.map(({ block, lane }) => ({ block, left: from + lane * width, width }));
    }),
  ];
}

/** O que a grade da semana desenha: de segunda a sexta, das 7h às 21h. */
export const GRID = { start: 7, end: 21 };
export const isOnGrid = ({ date, startMinute, endMinute }: BlockOccurrence) => ![0, 6].includes(weekdayOf(date)) && startMinute < GRID.end * 60 && endMinute > GRID.start * 60;
