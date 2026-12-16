import { z } from 'zod';
import { optionalId } from './helpers';

export const SCHEDULE_DAY_TYPES = ['WORK', 'HALF_DAY', 'DAY_OFF', 'VACATION'] as const;
export type ScheduleDayType = (typeof SCHEDULE_DAY_TYPES)[number];

export const SCHEDULE_DAY_TYPE_LABELS: Record<ScheduleDayType, string> = {
  WORK: 'Trabalho',
  HALF_DAY: 'Atestado',
  DAY_OFF: 'Folga',
  VACATION: 'Férias',
};

/** Dia sem jornada esperada (folga ou férias) — sem horário obrigatório / sem falta. */
export function isNonWorkingScheduleDay(dayType: ScheduleDayType | null | undefined): boolean {
  return dayType === 'DAY_OFF' || dayType === 'VACATION';
}

export const TIME_CLOCK_PUNCH_TYPES = ['CLOCK_IN', 'CLOCK_OUT'] as const;
export type TimeClockPunchType = (typeof TIME_CLOCK_PUNCH_TYPES)[number];

export const TIME_CLOCK_SOURCES = ['WEB', 'MOBILE'] as const;
export type TimeClockSource = (typeof TIME_CLOCK_SOURCES)[number];

/** Raio máximo (metros) para bater ponto pelo app (entregador e atendente). */
export const TIME_CLOCK_GEOFENCE_METERS = 300;

/**
 * Tamanho alvo da foto JPEG após compressão no servidor (~512 KB).
 * Usado na leitura/exibição; a compressão roda em background após gravar.
 */
export const TIME_CLOCK_PHOTO_MAX_BYTES = 512 * 1024;

/**
 * Tamanho máximo aceito no upload do app (foto da câmera sem compressão local).
 * ~5 MB binário ≈ ~6.7 MB em base64 no JSON.
 */
export const TIME_CLOCK_PHOTO_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

const timeHm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido (use HH:mm)')
  .optional()
  .nullable();

export const scheduleMonthQuerySchema = z.object({
  storeId: z.string().min(1),
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  /** Filtra colaboradores por papel: deliverers | attendants | all */
  roleFilter: z.enum(['deliverers', 'attendants', 'all']).default('all'),
});
export type ScheduleMonthQuery = z.infer<typeof scheduleMonthQuerySchema>;

export const upsertScheduleDaySchema = z
  .object({
    storeId: z.string().min(1),
    userId: z.string().min(1),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (YYYY-MM-DD)'),
    dayType: z.enum(SCHEDULE_DAY_TYPES),
    startTime: timeHm,
    endTime: timeHm,
    breakStart: timeHm,
    breakEnd: timeHm,
    notes: z.string().max(500).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (isNonWorkingScheduleDay(data.dayType)) return;
    if (!data.startTime || !data.endTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Informe entrada e saída para dia de trabalho.',
        path: ['startTime'],
      });
    }
  });
export type UpsertScheduleDayInput = z.infer<typeof upsertScheduleDaySchema>;

export const copyScheduleSchema = z.object({
  storeId: z.string().min(1),
  sourceYear: z.coerce.number().int().min(2020).max(2100),
  sourceMonth: z.coerce.number().int().min(1).max(12),
  targetYear: z.coerce.number().int().min(2020).max(2100),
  targetMonth: z.coerce.number().int().min(1).max(12),
  /** Se informado, copia só deste usuário; senão, todos da loja no mês origem. */
  sourceUserId: z.string().min(1).optional(),
  /** Se informado com sourceUserId, copia para outro colaborador. */
  targetUserId: z.string().min(1).optional(),
});
export type CopyScheduleInput = z.infer<typeof copyScheduleSchema>;

/** Remove dias da escala do mês para os colaboradores da unidade (respeita roleFilter). */
export const clearScheduleSchema = z.object({
  storeId: z.string().min(1),
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  roleFilter: z.enum(['deliverers', 'attendants', 'all']).default('all'),
});
export type ClearScheduleInput = z.infer<typeof clearScheduleSchema>;

/**
 * WEEKLY: a mesma semana se repete (modelo 5x2 da EC 141).
 * TWELVE_THIRTY_SIX: 12h de plantão e 36h de descanso, dia sim dia não (CLT art. 59-A).
 */
export const SCHEDULE_PATTERNS = ['WEEKLY', 'TWELVE_THIRTY_SIX'] as const;
export type SchedulePattern = (typeof SCHEDULE_PATTERNS)[number];

export const SCHEDULE_PATTERN_LABELS: Record<SchedulePattern, string> = {
  WEEKLY: 'Semanal 5x2',
  TWELVE_THIRTY_SIX: '12x36',
};

/** Plantão 12x36 tem exatamente 12 horas entre entrada e saída (pode cruzar a meia-noite). */
export const TWELVE_THIRTY_SIX_SHIFT_MINUTES = 12 * 60;

export function hmToMinutes(hm: string): number {
  const [h, m] = hm.slice(0, 5).split(':').map(Number);
  return h * 60 + m;
}

/** Duração do turno. Se a saída é no dia seguinte, soma as horas depois da meia-noite. */
export function shiftSpanMinutes(start: string, end: string): number {
  const startMin = hmToMinutes(start);
  const endMin = hmToMinutes(end);
  if (endMin === startMin) return 0;
  return endMin > startMin ? endMin - startMin : endMin + 24 * 60 - startMin;
}

function dateKeyToUtcDayNumber(key: string): number {
  const [year, month, day] = key.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/**
 * Dia de plantão no ciclo 12x36.
 * offsetDays 0: trabalha na data de início e folga no dia seguinte.
 * offsetDays 1: folga na data de início e trabalha no dia seguinte.
 * A fase não reinicia no dia 1 de cada mês, para não encostar dois plantões na virada.
 */
export function isTwelveThirtySixWorkDay(
  dateKey: string,
  anchorKey: string,
  offsetDays = 0,
): boolean {
  const diff = dateKeyToUtcDayNumber(dateKey) - dateKeyToUtcDayNumber(anchorKey);
  const worksOnAnchor = ((diff % 2) + 2) % 2 === 0;
  return ((offsetDays % 2) + 2) % 2 === 0 ? worksOnAnchor : !worksOnAnchor;
}

/**
 * Limite semanal da EC 141 / Decreto 13.173.
 * Até 15/12/2026: 44h. De 16/12/2026 a 15/12/2027: 42h. A partir de 16/12/2027: 40h.
 */
export function weeklyHourLimitOnDate(dateKey: string): 44 | 42 | 40 {
  if (dateKey < '2026-12-16') return 44;
  if (dateKey < '2027-12-16') return 42;
  return 40;
}

export function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function calendarDateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Menor limite semanal que vale em algum dia do mês (o padrão semanal precisa caber nele). */
export function strictWeeklyHourLimitForMonth(year: number, month: number): 44 | 42 | 40 {
  const total = daysInCalendarMonth(year, month);
  let limit: 44 | 42 | 40 = 44;
  for (let day = 1; day <= total; day += 1) {
    const onDay = weeklyHourLimitOnDate(calendarDateKey(year, month, day));
    if (onDay < limit) limit = onDay;
  }
  return limit;
}

/**
 * Teto de horas do mês-calendário: soma (limite do dia ÷ 7).
 * É a média mensal usada para ver se o 12x36 passou do limite constitucional.
 */
export function monthHourCeilingMinutes(year: number, month: number): number {
  const total = daysInCalendarMonth(year, month);
  let sum = 0;
  for (let day = 1; day <= total; day += 1) {
    sum += (weeklyHourLimitOnDate(calendarDateKey(year, month, day)) * 60) / 7;
  }
  return sum;
}

export function twelveThirtySixMonthStats(input: {
  year: number;
  month: number;
  anchorDate: string;
  startTime: string;
  endTime: string;
  offsetDays?: number;
}): { shifts: number; workedMinutes: number; ceilingMinutes: number } {
  const total = daysInCalendarMonth(input.year, input.month);
  const span = shiftSpanMinutes(input.startTime, input.endTime);
  let shifts = 0;
  for (let day = 1; day <= total; day += 1) {
    const key = calendarDateKey(input.year, input.month, day);
    if (isTwelveThirtySixWorkDay(key, input.anchorDate, input.offsetDays ?? 0)) shifts += 1;
  }
  return {
    shifts,
    workedMinutes: shifts * span,
    ceilingMinutes: monthHourCeilingMinutes(input.year, input.month),
  };
}

/** weekday: 0=Domingo … 6=Sábado (Date.getDay). */
export const WEEKDAY_LABELS_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'] as const;
export const WEEKDAY_LABELS = [
  'Domingo',
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
] as const;

export const weeklyScheduleDaySchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    dayType: z.enum(SCHEDULE_DAY_TYPES),
    startTime: timeHm,
    endTime: timeHm,
    breakStart: timeHm,
    breakEnd: timeHm,
  })
  .superRefine((data, ctx) => {
    if (isNonWorkingScheduleDay(data.dayType)) return;
    if (!data.startTime || !data.endTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Informe entrada 1 e saída 2 para dia de trabalho.',
        path: ['startTime'],
      });
    }
  });

export const upsertWeeklyScheduleSchema = z
  .object({
    storeId: z.string().min(1),
    name: z.string().min(1).max(120),
    active: z.boolean().default(true),
    pattern: z.enum(SCHEDULE_PATTERNS).default('WEEKLY'),
    days: z.array(weeklyScheduleDaySchema).max(7).optional(),
    cycleAnchorDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (YYYY-MM-DD)')
      .optional()
      .nullable(),
    cycleStartTime: timeHm,
    cycleEndTime: timeHm,
    cycleBreakStart: timeHm,
    cycleBreakEnd: timeHm,
    /** 0 trabalha na data de início; 1 folga nesse dia e trabalha no seguinte. */
    cycleOffsetDays: z.coerce.number().int().min(0).max(1).default(0),
  })
  .superRefine((data, ctx) => {
    if (data.pattern === 'TWELVE_THIRTY_SIX') {
      if (!data.cycleAnchorDate) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Informe o primeiro dia de plantão.',
          path: ['cycleAnchorDate'],
        });
      }
      if (!data.cycleStartTime || !data.cycleEndTime) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Informe a entrada e a saída do plantão de 12 horas.',
          path: ['cycleStartTime'],
        });
        return;
      }
      const span = shiftSpanMinutes(data.cycleStartTime, data.cycleEndTime);
      if (span !== TWELVE_THIRTY_SIX_SHIFT_MINUTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'No 12x36 a saída precisa ser 12 horas depois da entrada.',
          path: ['cycleEndTime'],
        });
      }
      const hasBreakStart = Boolean(data.cycleBreakStart);
      const hasBreakEnd = Boolean(data.cycleBreakEnd);
      if (hasBreakStart !== hasBreakEnd) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Informe o início e o fim do intervalo, ou deixe os dois em branco.',
          path: ['cycleBreakStart'],
        });
      }
      return;
    }

    if (!data.days || data.days.length !== 7) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Informe os 7 dias da semana.',
        path: ['days'],
      });
      return;
    }
    const weekdays = new Set(data.days.map((day) => day.weekday));
    if (weekdays.size !== 7) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Informe exatamente um dia para cada weekday 0–6.',
        path: ['days'],
      });
    }
  });
export type UpsertWeeklyScheduleInput = z.infer<typeof upsertWeeklyScheduleSchema>;

export const weeklyScheduleListQuerySchema = z.object({
  /** Opcional: sem storeId lista horários de todas as unidades acessíveis. */
  storeId: optionalId,
  /** active | inactive | all */
  status: z.enum(['active', 'inactive', 'all']).default('all'),
  q: z.string().max(120).optional(),
});
export type WeeklyScheduleListQuery = z.infer<typeof weeklyScheduleListQuerySchema>;

export const applyWeeklyScheduleSchema = z.object({
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  /** Se informado, sobrescreve a loja de referência do template só nesta aplicação. */
  storeId: z.string().min(1).optional(),
});
export type ApplyWeeklyScheduleInput = z.infer<typeof applyWeeklyScheduleSchema>;

export const applyStoreWeekliesSchema = z.object({
  storeId: z.string().min(1),
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
});
export type ApplyStoreWeekliesInput = z.infer<typeof applyStoreWeekliesSchema>;

export const timeClockMeQuerySchema = z.object({
  storeId: z.string().min(1),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type TimeClockMeQuery = z.infer<typeof timeClockMeQuerySchema>;

export const timeClockHistoryQuerySchema = z.object({
  storeId: z.string().min(1),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  userId: z.string().min(1).optional(),
});
export type TimeClockHistoryQuery = z.infer<typeof timeClockHistoryQuerySchema>;

/** Relatório mensal: escala planejada × batidas de ponto. */
export const timeClockReportQuerySchema = z.object({
  storeId: z.string().min(1),
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
  userId: z.string().min(1).optional(),
  roleFilter: z.enum(['deliverers', 'attendants', 'all']).default('all'),
});
export type TimeClockReportQuery = z.infer<typeof timeClockReportQuerySchema>;

/** Painel visual do dia: lojas, equipe e status do ponto. */
export const timeClockBoardQuerySchema = z.object({
  storeId: z.string().min(1).optional(),
});
export type TimeClockBoardQuery = z.infer<typeof timeClockBoardQuerySchema>;

/** Cartões de ponto (mesmo filtro do report flat). */
export const timeClockCardsQuerySchema = timeClockReportQuerySchema;
export type TimeClockCardsQuery = z.infer<typeof timeClockCardsQuerySchema>;

/** Fotos de batida de um dia (cartão de ponto na web). */
export const timeClockDayPhotosQuerySchema = z.object({
  storeId: z.string().min(1),
  userId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (YYYY-MM-DD)'),
});
export type TimeClockDayPhotosQuery = z.infer<typeof timeClockDayPhotosQuerySchema>;

/**
 * Dia completo no cartão = 2 entradas + 2 saídas (ENT.1/SAÍ.1/ENT.2/SAÍ.2).
 * Após isso o app/API não devem aceitar nova batida.
 */
export function isTimeClockDayComplete(
  punches: Array<{ type: TimeClockPunchType }>,
): boolean {
  let ins = 0;
  let outs = 0;
  for (const punch of punches) {
    if (punch.type === 'CLOCK_IN') ins += 1;
    else if (punch.type === 'CLOCK_OUT') outs += 1;
  }
  return ins >= 2 && outs >= 2;
}

export const TIME_CLOCK_PUNCH_SLOTS = ['ent1', 'sai1', 'ent2', 'sai2'] as const;
export type TimeClockPunchSlotKey = (typeof TIME_CLOCK_PUNCH_SLOTS)[number];

export const TIME_CLOCK_PUNCH_SLOT_LABELS: Record<TimeClockPunchSlotKey, string> = {
  ent1: 'ENT.1',
  sai1: 'SAÍ.1',
  ent2: 'ENT.2',
  sai2: 'SAÍ.2',
};

/** 1º CLOCK_IN → ENT.1, 1º CLOCK_OUT → SAÍ.1, 2º IN → ENT.2, 2º OUT → SAÍ.2 (ou `slot` explícito). */
export function assignTimeClockPunchSlots<T extends { id: string; type: TimeClockPunchType; punchedAt: string | Date; slot?: string | null }>(
  punches: T[],
): Array<T & { slot: TimeClockPunchSlotKey; slotLabel: string }> {
  const bySlot = resolveTimeClockSlotTimes(punches);
  const out: Array<T & { slot: TimeClockPunchSlotKey; slotLabel: string }> = [];
  for (const key of TIME_CLOCK_PUNCH_SLOTS) {
    const punch = bySlot[key];
    if (!punch) continue;
    out.push({
      ...punch,
      slot: key,
      slotLabel: TIME_CLOCK_PUNCH_SLOT_LABELS[key],
    });
  }
  return out.sort(
    (a, b) => new Date(a.punchedAt).getTime() - new Date(b.punchedAt).getTime(),
  );
}

export const TIME_CLOCK_DAY_STATUSES = [
  'OK',
  'LATE',
  'ABSENT',
  'INCOMPLETE',
  'JUSTIFIED',
  'DAY_OFF',
  'OFF_SCHEDULE',
] as const;
export type TimeClockDayStatus = (typeof TIME_CLOCK_DAY_STATUSES)[number];

export const TIME_CLOCK_DAY_STATUS_LABELS: Record<TimeClockDayStatus, string> = {
  OK: 'Presente',
  LATE: 'Atraso',
  ABSENT: 'Ausente',
  INCOMPLETE: 'Sem saída',
  JUSTIFIED: 'Abonado',
  DAY_OFF: 'Folga',
  OFF_SCHEDULE: 'Fora da escala',
};

export const timeClockPunchSchema = z.object({
  storeId: z.string().min(1),
  type: z.enum(TIME_CLOCK_PUNCH_TYPES),
  source: z.enum(TIME_CLOCK_SOURCES),
  /** Slot do cartão (atendente pode escolher após ENT.1). */
  slot: z.enum(TIME_CLOCK_PUNCH_SLOTS).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  accuracy: z.number().min(0).optional(),
  /** JPEG em base64 (sem prefixo data:); obrigatório no MOBILE. */
  photoBase64: z.string().min(1).optional(),
});
export type TimeClockPunchInput = z.infer<typeof timeClockPunchSchema>;

export function timeClockSlotPunchType(
  slot: TimeClockPunchSlotKey,
): TimeClockPunchType {
  return slot === 'ent1' || slot === 'ent2' ? 'CLOCK_IN' : 'CLOCK_OUT';
}

/** Preenche slots preferindo `slot` gravado; legado cai no 1º/2º IN/OUT. */
export function resolveTimeClockSlotTimes<
  T extends { type: TimeClockPunchType; punchedAt: string | Date; slot?: string | null },
>(punches: T[]): Record<TimeClockPunchSlotKey, T | null> {
  const result: Record<TimeClockPunchSlotKey, T | null> = {
    ent1: null,
    sai1: null,
    ent2: null,
    sai2: null,
  };
  const ordered = [...punches].sort(
    (a, b) => new Date(a.punchedAt).getTime() - new Date(b.punchedAt).getTime(),
  );
  const leftover: T[] = [];
  for (const punch of ordered) {
    const slot = punch.slot as TimeClockPunchSlotKey | null | undefined;
    if (slot && TIME_CLOCK_PUNCH_SLOTS.includes(slot) && !result[slot]) {
      result[slot] = punch;
    } else {
      leftover.push(punch);
    }
  }
  const leftoverIns = leftover.filter((p) => p.type === 'CLOCK_IN');
  const leftoverOuts = leftover.filter((p) => p.type === 'CLOCK_OUT');
  let ii = 0;
  let oi = 0;
  for (const key of TIME_CLOCK_PUNCH_SLOTS) {
    if (result[key]) continue;
    if (key === 'ent1' || key === 'ent2') {
      result[key] = leftoverIns[ii++] ?? null;
    } else {
      result[key] = leftoverOuts[oi++] ?? null;
    }
  }
  return result;
}

const optionalHmOrNull = z.preprocess((value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  return value;
}, z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido (use HH:mm)')
  .nullable()
  .optional());

/** Edição manual dos 4 slots do dia (master/gerente). */
export const upsertTimeClockDaySchema = z.object({
  storeId: z.string().min(1),
  userId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (YYYY-MM-DD)'),
  ent1: optionalHmOrNull,
  sai1: optionalHmOrNull,
  ent2: optionalHmOrNull,
  sai2: optionalHmOrNull,
});
export type UpsertTimeClockDayInput = z.infer<typeof upsertTimeClockDaySchema>;

/** Hora extra lançada à mão no cartão. O banco de horas não entra aqui. */
export const upsertTimeClockExtrasSchema = z.object({
  storeId: z.string().min(1),
  userId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (YYYY-MM-DD)'),
  extraDiurnaMinutes: z.number().int().min(0).max(23 * 60 + 59),
  extraNoturnaMinutes: z.number().int().min(0).max(23 * 60 + 59),
});
export type UpsertTimeClockExtrasInput = z.infer<typeof upsertTimeClockExtrasSchema>;
