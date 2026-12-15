'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  WEEKDAY_LABELS,
  calendarDateKey,
  canAccessHorarios,
  daysInCalendarMonth,
  isTwelveThirtySixWorkDay,
  shiftSpanMinutes,
  strictWeeklyHourLimitForMonth,
  twelveThirtySixMonthStats,
  type AuthUser,
  type ScheduleDayType,
  type SchedulePattern,
} from '@gas-erp/shared';
import { api, getToken } from '@/lib/api';
import { FilterBar, FilterField } from '@/components/filters';
import { useConfirm } from '@/components/confirm-dialog';
import { Alert, Button, Card, Input, Label, Select } from '@/components/ui';
import { PageLoader } from '@/components/brand-loader';
import { cn } from '@/lib/utils';

type DayDraft = {
  weekday: number;
  dayType: ScheduleDayType;
  startTime: string;
  endTime: string;
  breakStart: string;
  breakEnd: string;
};

type WeeklyItem = {
  id: string;
  userId: string;
  storeId: string;
  storeName: string;
  name: string;
  active: boolean;
  pattern?: SchedulePattern;
  type: string;
  summary: string;
  cycleAnchorDate?: string | null;
  cycleOffsetDays?: number;
  cycleStartTime?: string | null;
  cycleEndTime?: string | null;
  cycleBreakStart?: string | null;
  cycleBreakEnd?: string | null;
  user: { id: string; name: string; role: string; email: string };
  days: Array<{
    weekday: number;
    dayType: ScheduleDayType;
    startTime: string | null;
    endTime: string | null;
    breakStart: string | null;
    breakEnd: string | null;
  }>;
};

type EligibleUser = {
  id: string;
  name: string;
  role: string;
  email: string;
  defaultStoreId?: string | null;
};

const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

const ROLE_LABEL: Record<string, string> = {
  DELIVERER: 'Entregador',
  ATTENDANT: 'Atendente',
  STORE_MANAGER: 'Gerente',
};

/** 5x2: segunda a sexta, 8h com intervalo, sábado e domingo de folga. */
function fiveByTwoWeek(): DayDraft[] {
  return Array.from({ length: 7 }, (_, weekday) => {
    const off = weekday === 0 || weekday === 6;
    return {
      weekday,
      dayType: off ? 'DAY_OFF' : 'WORK',
      startTime: off ? '00:00' : '08:00',
      endTime: off ? '00:00' : '17:00',
      breakStart: off ? '00:00' : '12:00',
      breakEnd: off ? '00:00' : '13:00',
    };
  });
}

function todayKey(): string {
  const now = new Date();
  return calendarDateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

function formatHours(minutes: number): string {
  const rounded = Math.round(minutes);
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `${sign}${h}h` : `${sign}${h}h${String(m).padStart(2, '0')}`;
}

/** Segunda=1 … Domingo=0 no final da tabela (como no print). */
const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function minutesBetween(a: string, b: string): number {
  const [ah, am] = a.split(':').map(Number);
  const [bh, bm] = b.split(':').map(Number);
  return bh * 60 + bm - (ah * 60 + am);
}

function dayTotalLabel(day: DayDraft): string {
  if (day.dayType === 'DAY_OFF') return '0:00';
  let total = 0;
  if (day.startTime && day.breakStart) total += Math.max(0, minutesBetween(day.startTime, day.breakStart));
  if (day.breakEnd && day.endTime) total += Math.max(0, minutesBetween(day.breakEnd, day.endTime));
  if ((!day.breakStart || !day.breakEnd) && day.startTime && day.endTime) {
    total = Math.max(0, minutesBetween(day.startTime, day.endTime));
  }
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

export function WeeklySchedulesPanel({
  user,
  storeId: fixedStoreId,
  stores,
  showStoreFilter,
}: {
  user: AuthUser;
  storeId?: string;
  stores?: Array<{ id: string; name: string }>;
  showStoreFilter?: boolean;
}) {
  const canEdit = canAccessHorarios(user.role, user.permissions);
  const [storeId, setStoreId] = useState(fixedStoreId ?? '');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('all');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<WeeklyItem[]>([]);
  const [eligible, setEligible] = useState<EligibleUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const confirm = useConfirm();

  const [mode, setMode] = useState<'list' | 'form'>('list');
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [formUserId, setFormUserId] = useState('');
  const [formName, setFormName] = useState('');
  const [formActive, setFormActive] = useState(true);
  const [formStoreId, setFormStoreId] = useState('');
  const [pattern, setPattern] = useState<SchedulePattern>('WEEKLY');
  const [cycleAnchor, setCycleAnchor] = useState(todayKey);
  const [cycleOffset, setCycleOffset] = useState<0 | 1>(0);
  const [cycleStart, setCycleStart] = useState('07:00');
  const [cycleEnd, setCycleEnd] = useState('19:00');
  const [cycleBreakStart, setCycleBreakStart] = useState('');
  const [cycleBreakEnd, setCycleBreakEnd] = useState('');
  const [days, setDays] = useState<DayDraft[]>(fiveByTwoWeek);

  const now = new Date();
  const [applyYear, setApplyYear] = useState(now.getFullYear());
  const [applyMonth, setApplyMonth] = useState(now.getMonth() + 1);
  const [applyMsg, setApplyMsg] = useState<string | null>(null);

  useEffect(() => {
    if (fixedStoreId) setStoreId(fixedStoreId);
  }, [fixedStoreId]);

  useEffect(() => {
    if (!fixedStoreId && storeId && stores?.length && !stores.some((s) => s.id === storeId)) {
      setStoreId('');
    }
  }, [fixedStoreId, stores, storeId]);

  const load = useCallback(async () => {
    if (fixedStoreId && !storeId) {
      setLoading(false);
      setError('Selecione uma unidade');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ status });
      if (storeId) params.set('storeId', storeId);
      if (q.trim()) params.set('q', q.trim());
      const data = await api<{ items: WeeklyItem[]; eligibleUsers: EligibleUser[] }>(
        `/schedules/weeklies?${params}`,
        {},
        getToken(),
      );
      setItems(data.items);
      setEligible(data.eligibleUsers ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar horários');
      setItems([]);
      setEligible([]);
    } finally {
      setLoading(false);
    }
  }, [fixedStoreId, storeId, status, q]);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setEditingUserId(null);
    const first = eligible[0];
    setFormUserId(first?.id ?? '');
    setFormName(first?.name ?? '');
    setFormActive(true);
    const preferred =
      (first?.defaultStoreId && (!storeId || first.defaultStoreId === storeId)
        ? first.defaultStoreId
        : null)
      || storeId
      || stores?.[0]?.id
      || '';
    setFormStoreId(preferred);
    setPattern('WEEKLY');
    setCycleAnchor(todayKey());
    setCycleOffset(0);
    setCycleStart('07:00');
    setCycleEnd('19:00');
    setCycleBreakStart('');
    setCycleBreakEnd('');
    setDays(fiveByTwoWeek());
    setApplyMsg(null);
    setMode('form');
  }

  function openEdit(item: WeeklyItem) {
    setEditingUserId(item.userId);
    setFormUserId(item.userId);
    setFormName(item.name);
    setFormActive(item.active);
    setFormStoreId(item.storeId);
    setPattern(item.pattern === 'TWELVE_THIRTY_SIX' ? 'TWELVE_THIRTY_SIX' : 'WEEKLY');
    setCycleAnchor(item.cycleAnchorDate ?? todayKey());
    setCycleOffset(item.cycleOffsetDays === 1 ? 1 : 0);
    setCycleStart(item.cycleStartTime?.slice(0, 5) || '07:00');
    setCycleEnd(item.cycleEndTime?.slice(0, 5) || '19:00');
    setCycleBreakStart(item.cycleBreakStart?.slice(0, 5) || '');
    setCycleBreakEnd(item.cycleBreakEnd?.slice(0, 5) || '');
    const byWd = new Map(item.days.map((d) => [d.weekday, d]));
    setDays(
      fiveByTwoWeek().map((blank) => {
        const d = byWd.get(blank.weekday);
        if (!d) return blank;
        return {
          weekday: d.weekday,
          dayType: d.dayType,
          startTime:
            d.dayType === 'DAY_OFF' ? '00:00' : (d.startTime?.slice(0, 5) ?? '08:00'),
          endTime: d.dayType === 'DAY_OFF' ? '00:00' : (d.endTime?.slice(0, 5) ?? '17:00'),
          breakStart:
            d.dayType === 'DAY_OFF' ? '00:00' : (d.breakStart?.slice(0, 5) ?? '12:00'),
          breakEnd:
            d.dayType === 'DAY_OFF' ? '00:00' : (d.breakEnd?.slice(0, 5) ?? '13:00'),
        };
      }),
    );
    setApplyMsg(null);
    setMode('form');
  }

  function updateDay(weekday: number, patch: Partial<DayDraft>) {
    setDays((prev) => prev.map((d) => (d.weekday === weekday ? { ...d, ...patch } : d)));
  }

  function copyDayDown(weekday: number) {
    const idx = DISPLAY_ORDER.indexOf(weekday);
    if (idx < 0 || idx >= DISPLAY_ORDER.length - 1) return;
    const source = days.find((d) => d.weekday === weekday);
    const targetWd = DISPLAY_ORDER[idx + 1];
    if (!source || targetWd == null) return;
    updateDay(targetWd, {
      dayType: source.dayType,
      startTime: source.startTime,
      endTime: source.endTime,
      breakStart: source.breakStart,
      breakEnd: source.breakEnd,
    });
  }

  async function persistWeekly(): Promise<string> {
    if (!canEdit || !formUserId || !formStoreId) {
      throw new Error('Preencha colaborador e unidade.');
    }
    await api(
      `/schedules/weeklies/${formUserId}`,
      {
        method: 'PUT',
        body: JSON.stringify(
          pattern === 'TWELVE_THIRTY_SIX'
            ? {
                storeId: formStoreId,
                name: formName.trim() || 'Horário',
                active: formActive,
                pattern,
                cycleAnchorDate: cycleAnchor,
                cycleOffsetDays: cycleOffset,
                cycleStartTime: cycleStart,
                cycleEndTime: cycleEnd,
                cycleBreakStart: cycleBreakStart || null,
                cycleBreakEnd: cycleBreakEnd || null,
              }
            : {
                storeId: formStoreId,
                name: formName.trim() || 'Horário',
                active: formActive,
                pattern: 'WEEKLY',
                days: days.map((d) => ({
                  weekday: d.weekday,
                  dayType: d.dayType === 'DAY_OFF' ? 'DAY_OFF' : 'WORK',
                  startTime: d.dayType === 'DAY_OFF' ? null : d.startTime,
                  endTime: d.dayType === 'DAY_OFF' ? null : d.endTime,
                  breakStart: d.dayType === 'DAY_OFF' ? null : d.breakStart,
                  breakEnd: d.dayType === 'DAY_OFF' ? null : d.breakEnd,
                })),
              },
        ),
      },
      getToken(),
    );
    return formUserId;
  }

  async function saveForm() {
    if (!canEdit || !formUserId || !formStoreId) return;
    setSaving(true);
    setError(null);
    try {
      const userId = await persistWeekly();
      setEditingUserId(userId);
      await load();
      setApplyMsg('Horário salvo.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar horário');
    } finally {
      setSaving(false);
    }
  }

  async function removeWeekly(userId: string) {
    if (!canEdit) return;
    const ok = await confirm({
      title: 'Remover horário semanal',
      description: 'A escala já gerada a partir dele não será apagada.',
      confirmLabel: 'Remover',
      tone: 'danger',
    });
    if (!ok) return;
    setSaving(true);
    try {
      await api(`/schedules/weeklies/${userId}`, { method: 'DELETE' }, getToken());
      if (editingUserId === userId) setMode('list');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao remover');
    } finally {
      setSaving(false);
    }
  }

  async function applyToMonth() {
    if (!canEdit || !formUserId) {
      setError('Selecione o colaborador e salve o horário antes de aplicar.');
      return;
    }
    setSaving(true);
    setApplyMsg(null);
    setError(null);
    try {
      const userId = await persistWeekly();
      setEditingUserId(userId);
      const result = await api<{ created: number; skipped: number }>(
        `/schedules/weeklies/${userId}/apply`,
        {
          method: 'POST',
          body: JSON.stringify({
            year: applyYear,
            month: applyMonth,
            // Sem override: usa a unidade de referência salva no horário.
          }),
        },
        getToken(),
      );
      await load();
      setApplyMsg(
        `Aplicado em ${MONTH_NAMES[applyMonth - 1]}/${applyYear}: ${result.created} dia(s) preenchido(s), ${result.skipped} já existente(s) mantido(s).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao aplicar horário');
    } finally {
      setSaving(false);
    }
  }

  const weekLimitHours = strictWeeklyHourLimitForMonth(applyYear, applyMonth);
  const offDayCount = days.filter((day) => day.dayType === 'DAY_OFF').length;
  const weeklyWarnings = useMemo(() => {
    if (pattern !== 'WEEKLY') return [];
    const notes: string[] = [];
    if (offDayCount < 2) {
      notes.push('A escala 5x2 pede dois dias de folga na semana. Marque mais um dia como folga.');
    }
    const longDay = days.some((day) => {
      if (day.dayType === 'DAY_OFF') return false;
      const [h, m] = dayTotalLabel(day).split(':').map(Number);
      return h * 60 + m > 8 * 60;
    });
    if (longDay) {
      notes.push('Cada dia de trabalho da escala semanal deve ficar em até 8 horas.');
    }
    const weekMinutes = days.reduce((sum, day) => {
      const [h, m] = dayTotalLabel(day).split(':').map(Number);
      return sum + h * 60 + m;
    }, 0);
    if (weekMinutes > weekLimitHours * 60) {
      notes.push(
        `A semana soma ${formatHours(weekMinutes)} e o limite deste mês é ${weekLimitHours}h. Reduza a carga ou use a escala 12x36.`,
      );
    }
    return notes;
  }, [days, offDayCount, pattern, weekLimitHours]);

  const cyclePreview = useMemo(() => {
    if (pattern !== 'TWELVE_THIRTY_SIX' || !cycleAnchor || !cycleStart || !cycleEnd) return null;
    const span = shiftSpanMinutes(cycleStart, cycleEnd);
    if (span !== 12 * 60) {
      return { invalid: true as const, span };
    }
    const stats = twelveThirtySixMonthStats({
      year: applyYear,
      month: applyMonth,
      anchorDate: cycleAnchor,
      startTime: cycleStart,
      endTime: cycleEnd,
      offsetDays: cycleOffset,
    });
    const totalDays = daysInCalendarMonth(applyYear, applyMonth);
    const sample: string[] = [];
    for (let day = 1; day <= totalDays && sample.length < 8; day += 1) {
      const key = calendarDateKey(applyYear, applyMonth, day);
      if (isTwelveThirtySixWorkDay(key, cycleAnchor, cycleOffset)) {
        sample.push(key.slice(8));
      }
    }
    return { invalid: false as const, span, stats, sample };
  }, [applyMonth, applyYear, cycleAnchor, cycleEnd, cycleOffset, cycleStart, pattern]);

  const weekTotal = useMemo(
    () =>
      days.reduce((sum, d) => {
        const label = dayTotalLabel(d);
        const [h, m] = label.split(':').map(Number);
        return sum + h * 60 + m;
      }, 0),
    [days],
  );

  const userOptions = useMemo(() => {
    if (editingUserId) {
      const current = items.find((i) => i.userId === editingUserId);
      return current
        ? [{ id: current.userId, name: current.user.name, role: current.user.role, email: current.user.email }]
        : eligible;
    }
    return eligible;
  }, [editingUserId, items, eligible]);

  if (loading && mode === 'list') return <PageLoader label="Carregando horários…" />;

  if (mode === 'form') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {editingUserId ? 'Editar horário' : 'Novo horário'}
            </h2>
            <p className="text-sm text-slate-500">
              Um padrão por pessoa. A semanal 5x2 repete a mesma semana; a 12x36 alterna plantão e
              descanso a partir de uma data. Status Inativo tira a pessoa da escala e do ponto.
            </p>
          </div>
          <Button type="button" variant="secondary" onClick={() => setMode('list')}>
            Voltar à lista
          </Button>
        </div>

        {error ? (
          <Alert>{error}</Alert>
        ) : null}
        {applyMsg ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {applyMsg}
          </div>
        ) : null}

        <Card className="space-y-4 p-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <Label>Colaborador</Label>
              <Select
                value={formUserId}
                disabled={Boolean(editingUserId) || !canEdit}
                onChange={(e) => {
                  const id = e.target.value;
                  setFormUserId(id);
                  const u = userOptions.find((x) => x.id === id);
                  if (u) setFormName(u.name);
                  if (!fixedStoreId && u && 'defaultStoreId' in u && u.defaultStoreId) {
                    setFormStoreId(u.defaultStoreId);
                  }
                }}
              >
                {userOptions.length === 0 ? (
                  <option value="">Nenhum disponível</option>
                ) : (
                  userOptions.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({ROLE_LABEL[u.role] ?? u.role})
                    </option>
                  ))
                )}
              </Select>
            </div>
            <div>
              <Label>Nome do horário</Label>
              <Input
                value={formName}
                disabled={!canEdit}
                onChange={(e) => setFormName(e.target.value)}
              />
            </div>
            <div>
              <Label>Unidade de referência</Label>
              <Select
                value={formStoreId}
                disabled={!canEdit || Boolean(fixedStoreId)}
                onChange={(e) => setFormStoreId(e.target.value)}
              >
                {(stores ?? [{ id: storeId, name: 'Unidade' }]).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-slate-500">
                Preferencialmente a unidade padrão do colaborador. O horário vale para a pessoa;
                em dias pontuais o gestor pode trocar a unidade na tela Escalas.
              </p>
            </div>
            <div>
              <Label>Status</Label>
              <div className="mt-2 flex gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    checked={formActive}
                    disabled={!canEdit}
                    onChange={() => setFormActive(true)}
                  />
                  Ativo
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    checked={!formActive}
                    disabled={!canEdit}
                    onChange={() => setFormActive(false)}
                  />
                  Inativo
                </label>
              </div>
            </div>
          </div>

          <div>
            <Label>Tipo de escala</Label>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label
                className={cn(
                  'cursor-pointer rounded-lg border px-3 py-2 text-sm',
                  pattern === 'WEEKLY'
                    ? 'border-brand-500 bg-brand-50'
                    : 'border-slate-200 bg-white',
                )}
              >
                <input
                  type="radio"
                  className="mr-2"
                  checked={pattern === 'WEEKLY'}
                  disabled={!canEdit}
                  onChange={() => setPattern('WEEKLY')}
                />
                <span className="font-medium text-slate-900">Semanal 5x2</span>
                <p className="mt-1 text-xs text-slate-500">
                  A mesma semana se repete no mês. Dois dias de folga e até 8 horas por dia.
                </p>
              </label>
              <label
                className={cn(
                  'cursor-pointer rounded-lg border px-3 py-2 text-sm',
                  pattern === 'TWELVE_THIRTY_SIX'
                    ? 'border-brand-500 bg-brand-50'
                    : 'border-slate-200 bg-white',
                )}
              >
                <input
                  type="radio"
                  className="mr-2"
                  checked={pattern === 'TWELVE_THIRTY_SIX'}
                  disabled={!canEdit}
                  onChange={() => setPattern('TWELVE_THIRTY_SIX')}
                />
                <span className="font-medium text-slate-900">12x36</span>
                <p className="mt-1 text-xs text-slate-500">
                  12 horas de plantão e 36 de descanso. A dupla usa a mesma data: um trabalha, o outro entra no dia seguinte.
                </p>
              </label>
            </div>
          </div>

          {pattern === 'WEEKLY' && weeklyWarnings.length > 0 ? (
            <Alert>
              {weeklyWarnings.join(' ')} A partir de 16/12/2026 o limite semanal é 42h; a partir de 16/12/2027, 40h.
            </Alert>
          ) : null}

          {pattern === 'TWELVE_THIRTY_SIX' ? (
            <div className="space-y-3 rounded-lg border border-slate-200 p-3">
              <div>
                <Label>Na data de início, este funcionário</Label>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <label
                    className={cn(
                      'cursor-pointer rounded-lg border px-3 py-2 text-sm',
                      cycleOffset === 0 ? 'border-brand-500 bg-brand-50' : 'border-slate-200',
                    )}
                  >
                    <input
                      type="radio"
                      className="mr-2"
                      checked={cycleOffset === 0}
                      disabled={!canEdit}
                      onChange={() => setCycleOffset(0)}
                    />
                    <span className="font-medium">Trabalha</span>
                    <p className="mt-1 text-xs text-slate-500">
                      Entra na data escolhida e folga no dia seguinte.
                    </p>
                  </label>
                  <label
                    className={cn(
                      'cursor-pointer rounded-lg border px-3 py-2 text-sm',
                      cycleOffset === 1 ? 'border-brand-500 bg-brand-50' : 'border-slate-200',
                    )}
                  >
                    <input
                      type="radio"
                      className="mr-2"
                      checked={cycleOffset === 1}
                      disabled={!canEdit}
                      onChange={() => setCycleOffset(1)}
                    />
                    <span className="font-medium">Folga e entra no dia seguinte</span>
                    <p className="mt-1 text-xs text-slate-500">
                      Cobre a folga de quem trabalha na data de início.
                    </p>
                  </label>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <Label>Data de início da dupla</Label>
                  <Input
                    type="date"
                    value={cycleAnchor}
                    disabled={!canEdit}
                    onChange={(e) => setCycleAnchor(e.target.value)}
                  />
                </div>
                <div>
                  <Label>Entrada</Label>
                  <Input
                    type="time"
                    value={cycleStart}
                    disabled={!canEdit}
                    onChange={(e) => setCycleStart(e.target.value)}
                  />
                </div>
                <div>
                  <Label>Saída</Label>
                  <Input
                    type="time"
                    value={cycleEnd}
                    disabled={!canEdit}
                    onChange={(e) => setCycleEnd(e.target.value)}
                  />
                </div>
                <div>
                  <Label>Intervalo início</Label>
                  <Input
                    type="time"
                    value={cycleBreakStart}
                    disabled={!canEdit}
                    onChange={(e) => setCycleBreakStart(e.target.value)}
                  />
                </div>
                <div>
                  <Label>Intervalo fim</Label>
                  <Input
                    type="time"
                    value={cycleBreakEnd}
                    disabled={!canEdit}
                    onChange={(e) => setCycleBreakEnd(e.target.value)}
                  />
                </div>
              </div>
              <p className="text-xs text-slate-500">
                Use a mesma data nos dois funcionários. Um marca Trabalha e o outro marca Folga.
                A alternância segue no mês seguinte: quem trabalhou no dia 31 folga no dia 1.
                A saída precisa fechar 12 horas depois da entrada. O intervalo é opcional.
              </p>
              {cyclePreview?.invalid ? (
                <Alert>
                  Este turno tem {formatHours(cyclePreview.span)}, e o 12x36 pede 12 horas.
                </Alert>
              ) : cyclePreview ? (
                <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">
                  Em {MONTH_NAMES[applyMonth - 1]}/{applyYear}: {cyclePreview.stats.shifts} plantões (
                  {formatHours(cyclePreview.stats.workedMinutes)}), teto do mês{' '}
                  {formatHours(cyclePreview.stats.ceilingMinutes)}.
                  {cyclePreview.stats.workedMinutes - cyclePreview.stats.ceilingMinutes > 30
                    ? ` Passa ${formatHours(cyclePreview.stats.workedMinutes - cyclePreview.stats.ceilingMinutes)} do limite.`
                    : ' Dentro do limite do mês.'}
                  {cyclePreview.sample.length > 0
                    ? ` Primeiros dias de plantão: ${cyclePreview.sample.join(', ')}.`
                    : ''}
                </div>
              ) : null}
            </div>
          ) : (
          <div className="space-y-2">
          <div className="flex justify-end">
            <Button
              type="button"
              variant="secondary"
              disabled={!canEdit}
              onClick={() => setDays(fiveByTwoWeek())}
            >
              Preencher 5x2
            </Button>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Dia</th>
                  <th className="px-3 py-2">Entrada 1</th>
                  <th className="px-3 py-2">Saída 1</th>
                  <th className="px-3 py-2">Entrada 2</th>
                  <th className="px-3 py-2">Saída 2</th>
                  <th className="px-3 py-2">Total</th>
                  <th className="px-3 py-2">Folga</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {DISPLAY_ORDER.map((weekday) => {
                  const day = days.find((d) => d.weekday === weekday)!;
                  const off = day.dayType === 'DAY_OFF';
                  return (
                    <tr key={weekday} className="border-t border-slate-100">
                      <td className="px-3 py-2 font-medium text-slate-800">
                        {WEEKDAY_LABELS[weekday]}
                      </td>
                      {(['startTime', 'breakStart', 'breakEnd', 'endTime'] as const).map((field) => (
                        <td key={field} className="px-2 py-1.5">
                          <Input
                            type="time"
                            className="h-9 w-[7.5rem]"
                            value={off ? '00:00' : day[field]}
                            disabled={!canEdit || off}
                            onChange={(e) => updateDay(weekday, { [field]: e.target.value })}
                          />
                        </td>
                      ))}
                      <td className="px-3 py-2 tabular-nums text-slate-600">{dayTotalLabel(day)}</td>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={off}
                          disabled={!canEdit}
                          onChange={(e) =>
                            updateDay(
                              weekday,
                              e.target.checked
                                ? {
                                    dayType: 'DAY_OFF',
                                    startTime: '00:00',
                                    endTime: '00:00',
                                    breakStart: '00:00',
                                    breakEnd: '00:00',
                                  }
                                : {
                                    dayType: 'WORK',
                                    startTime: '08:00',
                                    endTime: '17:00',
                                    breakStart: '12:00',
                                    breakEnd: '13:00',
                                  },
                            )
                          }
                        />
                      </td>
                      <td className="px-2 py-2">
                        <button
                          type="button"
                          title="Copiar para o dia abaixo"
                          disabled={!canEdit}
                          className="rounded px-2 py-1 text-brand-600 hover:bg-brand-50 disabled:opacity-40"
                          onClick={() => copyDayDown(weekday)}
                        >
                          ↓
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-200 bg-slate-50 font-medium">
                  <td className="px-3 py-2" colSpan={5}>
                    Total da semana
                  </td>
                  <td className="px-3 py-2 tabular-nums">
                    {Math.floor(weekTotal / 60)}:{String(weekTotal % 60).padStart(2, '0')}
                  </td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
          </div>
          )}

          <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div>
              <Label>Aplicar ao mês</Label>
              <Select value={String(applyMonth)} onChange={(e) => setApplyMonth(Number(e.target.value))}>
                {MONTH_NAMES.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label>Ano</Label>
              <Input
                type="number"
                className="w-28"
                value={applyYear}
                onChange={(e) => setApplyYear(Number(e.target.value))}
              />
            </div>
            <Button type="button" variant="secondary" disabled={!canEdit || saving} onClick={() => void applyToMonth()}>
              Aplicar (só dias vazios)
            </Button>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={!canEdit || saving || !formUserId} onClick={() => void saveForm()}>
              {saving ? 'Salvando…' : 'Salvar horário'}
            </Button>
            {editingUserId ? (
              <Button
                type="button"
                variant="secondary"
                disabled={!canEdit || saving}
                onClick={() => void removeWeekly(editingUserId)}
              >
                Excluir
              </Button>
            ) : null}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <FilterBar>
        {showStoreFilter && stores ? (
          <FilterField label="Filtrar unidade">
            <Select value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">Todos</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </FilterField>
        ) : null}
        <FilterField label="Status">
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value as 'active' | 'inactive' | 'all')}
          >
            <option value="all">Todos</option>
            <option value="active">Ativos</option>
            <option value="inactive">Inativos</option>
          </Select>
        </FilterField>
        <FilterField label="Buscar">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nome…" />
        </FilterField>
        {canEdit ? (
          <div className="flex items-end">
            <Button type="button" disabled={eligible.length === 0} onClick={openCreate}>
              + Adicionar
            </Button>
          </div>
        ) : null}
      </FilterBar>

      {error ? (
        <Alert>{error}</Alert>
      ) : null}

      <Card className="overflow-hidden p-0">
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Nome</th>
                <th className="px-4 py-3">Tipo</th>
                <th className="px-4 py-3">Horário</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    Nenhum horário cadastrado{storeId ? ' nesta unidade' : ''}.
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="border-t border-slate-100">
                    <td className="px-4 py-3 font-medium text-slate-900">{item.name}</td>
                    <td className="px-4 py-3 text-slate-600">{item.type}</td>
                    <td className="max-w-xl px-4 py-3 text-slate-600">{item.summary}</td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-xs font-medium',
                          item.active
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-600',
                        )}
                      >
                        {item.active ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-2">
                        <Button type="button" variant="secondary" onClick={() => openEdit(item)}>
                          Editar
                        </Button>
                        {canEdit ? (
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => void removeWeekly(item.userId)}
                          >
                            Excluir
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
