'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { TimeClockDayStatus } from '@gas-erp/shared';
import { formatCnpj } from '@/lib/utils';

export const TIME_CLOCK_CARD_WIDTH = 980;

export type PunchSlotKey = 'ent1' | 'sai1' | 'ent2' | 'sai2';

export type TimeClockCard = {
  header: {
    companyName: string;
    cnpj: string | null;
    storeName: string;
    userId: string;
    userName: string;
    cpf: string | null;
    pis: string | null;
    admittedAt: string | null;
    jobTitle: string | null;
    role: string;
    roleLabel: string;
  };
  horarioTrabalho: Array<{
    weekday: string;
    previsto: string;
    ent1: string | null;
    sai1: string | null;
    ent2: string | null;
    sai2: string | null;
  }>;
  days: Array<{
    date: string;
    day: number;
    weekday: string;
    previsto: string;
    ent1: string | null;
    sai1: string | null;
    ent2: string | null;
    sai2: string | null;
    hasPhotos?: boolean;
    extraDiurnaMinutes?: number;
    extraNoturnaMinutes?: number;
    bancoMinutes?: number;
    status: TimeClockDayStatus;
    statusLabel: string;
    justifications?: Array<{
      id: string;
      type: string;
      typeLabel: string;
      label: string;
      abona: boolean;
      hasFile: boolean;
    }>;
  }>;
};

/** Cor do marcador de status por dia (só na tela; o PDF sai sem a coluna). */
const STATUS_TONE: Record<string, { bg: string; fg: string; mark: string }> = {
  OK: { bg: '#dcfce7', fg: '#166534', mark: '✔' },
  LATE: { bg: '#fef3c7', fg: '#92400e', mark: '!' },
  ABSENT: { bg: '#fee2e2', fg: '#991b1b', mark: '✕' },
  INCOMPLETE: { bg: '#ffedd5', fg: '#9a3412', mark: '~' },
  JUSTIFIED: { bg: '#dbeafe', fg: '#1e40af', mark: '⚑' },
  DAY_OFF: { bg: '#f1f5f9', fg: '#475569', mark: '·' },
  OFF_SCHEDULE: { bg: '#ede9fe', fg: '#5b21b6', mark: '+' },
};

export type DayPunchSlots = {
  ent1: string | null;
  sai1: string | null;
  ent2: string | null;
  sai2: string | null;
};

const SLOT_KEYS: PunchSlotKey[] = ['ent1', 'sai1', 'ent2', 'sai2'];

const EXTRA_COLUMNS: Array<{
  key: 'extraDiurna' | 'extraNoturna' | 'banco';
  label: string;
  title: string;
}> = [
  { key: 'extraDiurna', label: 'HE DIUR.', title: 'Hora extra diurna, lançada à mão' },
  { key: 'extraNoturna', label: 'HE NOT.', title: 'Hora extra noturna, lançada à mão' },
  {
    key: 'banco',
    label: 'BANCO',
    title: 'Horas batidas menos a carga do dia. Se a jornada fecha, o saldo fica zerado.',
  },
];

const DAY_COLUMNS: Array<{
  key: string;
  label: string;
  align?: 'left' | 'center';
  width?: number;
}> = [
  { key: 'dia', label: 'DIA', align: 'left', width: 58 },
  { key: 'previsto', label: 'PREVISTO', align: 'left', width: 82 },
  { key: 'ent1', label: 'ENT.1', align: 'center' },
  { key: 'sai1', label: 'SAÍ.1', align: 'center' },
  { key: 'ent2', label: 'ENT.2', align: 'center' },
  { key: 'sai2', label: 'SAÍ.2', align: 'center' },
];

/** Remove marcador (M) e normaliza para HH:mm ou null. */
export function punchDisplayToHm(value?: string | null): string | null {
  if (!value || value === '—') return null;
  const match = value.replace(/\(M\)/gi, '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

export function formatDurationHm(totalMinutes?: number | null): string {
  const mins = Math.max(0, Math.round(totalMinutes ?? 0));
  if (mins <= 0) return '';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Saldo HH:mm. Negativo leva o sinal. Zero fica vazio. */
export function formatSignedDurationHm(totalMinutes?: number | null): string {
  const mins = Math.round(totalMinutes ?? 0);
  if (mins === 0) return '';
  const sign = mins < 0 ? '-' : '';
  const abs = Math.abs(mins);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Aceita HH:mm. Vazio vira zero. */
export function parseDurationHm(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const match = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

export function dayToPunchSlots(day: TimeClockCard['days'][number]): DayPunchSlots {
  return {
    ent1: punchDisplayToHm(day.ent1),
    sai1: punchDisplayToHm(day.sai1),
    ent2: punchDisplayToHm(day.ent2),
    sai2: punchDisplayToHm(day.sai2),
  };
}

/** Ao limpar um slot, zera os seguintes para manter a sequência válida. */
export function applySlotEdit(
  current: DayPunchSlots,
  slot: PunchSlotKey,
  value: string | null,
): DayPunchSlots {
  const next = { ...current, [slot]: value };
  if (value == null) {
    const idx = SLOT_KEYS.indexOf(slot);
    for (let i = idx + 1; i < SLOT_KEYS.length; i += 1) {
      next[SLOT_KEYS[i]] = null;
    }
  }
  return next;
}

function formatCpf(value?: string | null) {
  if (!value) return '—';
  const d = value.replace(/\D/g, '').slice(0, 11);
  if (d.length !== 11) return value;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

function formatDateBr(value?: string | null) {
  if (!value) return '—';
  const [y, m, d] = value.split('-');
  if (!y || !m || !d) return value;
  return `${d}/${m}/${y}`;
}

const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

/** Evita border-collapse (html2canvas corta texto nas bordas). */
const tableStyle: CSSProperties = {
  width: '100%',
  borderCollapse: 'separate',
  borderSpacing: 0,
  tableLayout: 'fixed',
};

const cellBase: CSSProperties = {
  borderTop: '1px solid #222',
  borderLeft: '1px solid #222',
  padding: '2px 3px',
  verticalAlign: 'middle',
  lineHeight: '1.2',
  background: '#fff',
  fontSize: 9,
  // Rede de segurança: com `table-layout: fixed` um conteúdo maior que a coluna
  // transborda por cima das vizinhas em vez de ser cortado.
  overflow: 'hidden',
  overflowWrap: 'anywhere',
};

function cellStyle(opts?: {
  lastCol?: boolean;
  lastRow?: boolean;
  header?: boolean;
  center?: boolean;
  nowrap?: boolean;
  editable?: boolean;
}): CSSProperties {
  return {
    ...cellBase,
    borderRight: opts?.lastCol ? '1px solid #222' : undefined,
    borderBottom: opts?.lastRow ? '1px solid #222' : undefined,
    background: opts?.header ? '#efefef' : opts?.editable ? '#fffbeb' : '#fff',
    fontWeight: opts?.header ? 700 : 400,
    textAlign: opts?.center ? 'center' : 'left',
    whiteSpace: opts?.nowrap ? 'nowrap' : 'normal',
    cursor: opts?.editable ? 'pointer' : undefined,
  };
}

function EditablePunchCell({
  display,
  editable,
  busy,
  style,
  onSave,
}: {
  display: string;
  editable: boolean;
  busy: boolean;
  style: CSSProperties;
  onSave: (value: string | null) => Promise<void> | void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  function startEdit() {
    if (!editable || busy) return;
    setDraft(punchDisplayToHm(display) ?? '');
    setEditing(true);
  }

  async function commit() {
    if (savingRef.current) return;
    const next = draft.trim() === '' ? null : punchDisplayToHm(draft.trim() || null);
    if (draft.trim() && !next) {
      return;
    }
    const prev = punchDisplayToHm(display);
    if (next === prev) {
      setEditing(false);
      return;
    }
    savingRef.current = true;
    try {
      await onSave(next);
      setEditing(false);
    } finally {
      savingRef.current = false;
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setEditing(false);
    }
  }

  if (editing) {
    return (
      <td style={{ ...style, padding: 1, background: '#fff' }}>
        <input
          ref={inputRef}
          type="time"
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={onKeyDown}
          style={{
            width: '100%',
            border: '1px solid #f59e0b',
            borderRadius: 3,
            padding: '1px 2px',
            fontSize: 9,
            textAlign: 'center',
          }}
        />
      </td>
    );
  }

  return (
    <td
      style={style}
      onClick={startEdit}
      title={editable ? 'Clique para editar' : undefined}
    >
      {display}
    </td>
  );
}

function EditableDurationCell({
  minutes,
  editable,
  busy,
  style,
  onSave,
}: {
  minutes: number;
  editable: boolean;
  busy: boolean;
  style: CSSProperties;
  onSave: (minutes: number) => Promise<void> | void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const display = formatDurationHm(minutes) || '—';

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  function startEdit() {
    if (!editable || busy) return;
    setDraft(formatDurationHm(minutes));
    setInvalid(false);
    setEditing(true);
  }

  async function commit() {
    if (savingRef.current) return;
    const next = parseDurationHm(draft);
    if (next == null) {
      setInvalid(true);
      return;
    }
    if (next === minutes) {
      setEditing(false);
      return;
    }
    savingRef.current = true;
    try {
      await onSave(next);
      setEditing(false);
    } finally {
      savingRef.current = false;
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setEditing(false);
    }
  }

  if (editing) {
    return (
      <td style={{ ...style, padding: 1, background: '#fff' }}>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          placeholder="00:00"
          value={draft}
          disabled={busy}
          onChange={(e) => {
            setDraft(e.target.value);
            setInvalid(false);
          }}
          onBlur={() => void commit()}
          onKeyDown={onKeyDown}
          style={{
            width: '100%',
            border: `1px solid ${invalid ? '#dc2626' : '#f59e0b'}`,
            borderRadius: 3,
            padding: '1px 2px',
            fontSize: 9,
            textAlign: 'center',
          }}
        />
      </td>
    );
  }

  return (
    <td style={style} onClick={startEdit} title={editable ? 'Clique e informe HH:mm' : undefined}>
      {display}
    </td>
  );
}

export function TimeClockCardView({
  card,
  year,
  month,
  className,
  editable = false,
  savingKey = null,
  onPunchEdit,
  onExtrasEdit,
  onViewPhotos,
  showStatusColumn,
  onAddJustification,
}: {
  card: TimeClockCard;
  year: number;
  month: number;
  className?: string;
  /** Quando true, ENT/SAÍ e as horas extras são editáveis (não usar no PDF). */
  editable?: boolean;
  savingKey?: string | null;
  onPunchEdit?: (args: {
    date: string;
    slot: PunchSlotKey;
    value: string | null;
    slots: DayPunchSlots;
  }) => Promise<void> | void;
  onExtrasEdit?: (args: {
    date: string;
    extraDiurnaMinutes: number;
    extraNoturnaMinutes: number;
  }) => Promise<void> | void;
  /** Botão de fotos à direita (só na tela web; omitir no PDF). */
  onViewPhotos?: (date: string) => void;
  /** Coluna de status + ação de justificativa. Só na tela; o PDF sai sem. */
  showStatusColumn?: boolean;
  onAddJustification?: (date: string) => void;
}) {
  const showPhotosCol = Boolean(onViewPhotos);
  const showStatus = Boolean(showStatusColumn);
  const { header, horarioTrabalho, days } = card;
  const monthTotals = useMemo(
    () =>
      days.reduce(
        (sum, day) => ({
          extraDiurna: sum.extraDiurna + (day.extraDiurnaMinutes ?? 0),
          extraNoturna: sum.extraNoturna + (day.extraNoturnaMinutes ?? 0),
          banco: sum.banco + (day.bancoMinutes ?? 0),
        }),
        { extraDiurna: 0, extraNoturna: 0, banco: 0 },
      ),
    [days],
  );
  const cnpj = formatCnpj(header.cnpj) || '—';
  const weekCols = horarioTrabalho.length + 1;
  const hasTrailingCols = showPhotosCol || Boolean(onAddJustification);

  return (
    <div
      className={className}
      data-time-clock-card={header.userId}
      style={{
        width: TIME_CLOCK_CARD_WIDTH,
        maxWidth: '100%',
        background: '#fff',
        color: '#111',
        fontFamily: 'Arial, Helvetica, sans-serif',
        fontSize: 10,
        lineHeight: 1.3,
        padding: 12,
        boxSizing: 'border-box',
      }}
    >
      <div style={{ textAlign: 'center', fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
        Cartão de Ponto — {MONTH_NAMES[month - 1]} / {year}
      </div>

      <table style={{ ...tableStyle, marginBottom: 8, tableLayout: 'auto' }}>
        <tbody>
          <tr>
            <td style={{ padding: '2px 0', width: '55%', fontSize: 10 }}>
              <strong>Empresa:</strong> {header.companyName}
            </td>
            <td style={{ padding: '2px 0', fontSize: 10 }}>
              <strong>CNPJ:</strong> {cnpj}
            </td>
          </tr>
          <tr>
            <td style={{ padding: '2px 0', fontSize: 10 }}>
              <strong>Funcionário:</strong> {header.userName}
            </td>
            <td style={{ padding: '2px 0', fontSize: 10 }}>
              <strong>Cargo:</strong> {header.jobTitle || header.roleLabel}
            </td>
          </tr>
          <tr>
            <td style={{ padding: '2px 0', fontSize: 10 }}>
              <strong>CPF:</strong> {formatCpf(header.cpf)}
            </td>
            <td style={{ padding: '2px 0', fontSize: 10 }}>
              <strong>PIS:</strong> {header.pis || '—'}
            </td>
          </tr>
          <tr>
            <td style={{ padding: '2px 0', fontSize: 10 }}>
              <strong>Admissão:</strong> {formatDateBr(header.admittedAt)}
            </td>
            <td style={{ padding: '2px 0', fontSize: 10 }}>
              <strong>Unidade:</strong> {header.storeName}
            </td>
          </tr>
        </tbody>
      </table>

      <div style={{ fontWeight: 700, marginBottom: 3, fontSize: 10 }}>Horário de trabalho</div>
      <table style={{ ...tableStyle, marginBottom: 10 }}>
        <thead>
          <tr>
            {['', ...horarioTrabalho.map((h) => h.weekday)].map((label, idx) => (
              <th
                key={label || 'blank'}
                style={cellStyle({
                  header: true,
                  center: true,
                  lastCol: idx === weekCols - 1,
                })}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['ENT.1', 'ent1'],
              ['SAÍ.1', 'sai1'],
              ['ENT.2', 'ent2'],
              ['SAÍ.2', 'sai2'],
            ] as const
          ).map(([label, key], rowIdx, rows) => (
            <tr key={label}>
              <td
                style={cellStyle({
                  header: true,
                  lastRow: rowIdx === rows.length - 1,
                })}
              >
                {label}
              </td>
              {horarioTrabalho.map((h, colIdx) => {
                const value =
                  key === 'ent1'
                    ? (h.ent1 ?? (h.previsto === 'Folga' ? 'Folga' : '—'))
                    : (h[key] ?? '—');
                return (
                  <td
                    key={`${h.weekday}-${key}`}
                    style={cellStyle({
                      center: true,
                      lastCol: colIdx === horarioTrabalho.length - 1,
                      lastRow: rowIdx === rows.length - 1,
                    })}
                  >
                    {value}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <table style={tableStyle}>
        <colgroup>
          {showStatus ? <col style={{ width: 26 }} /> : null}
          {DAY_COLUMNS.map((col) => (
            <col key={col.key} style={col.width ? { width: col.width } : undefined} />
          ))}
          {EXTRA_COLUMNS.map((col) => (
            <col key={col.key} style={{ width: 52 }} />
          ))}
          {showPhotosCol ? <col /> : null}
          {onAddJustification ? <col /> : null}
        </colgroup>
        <thead>
          <tr>
            {showStatus ? (
              <th style={cellStyle({ header: true, center: true })} title="Situação do dia">
                ST
              </th>
            ) : null}
            {DAY_COLUMNS.map((col) => (
              <th
                key={col.key}
                style={cellStyle({
                  header: true,
                  center: col.align !== 'left',
                })}
              >
                {col.label}
              </th>
            ))}
            {EXTRA_COLUMNS.map((col, idx) => (
              <th
                key={col.key}
                title={col.title}
                style={cellStyle({
                  header: true,
                  center: true,
                  lastCol: !hasTrailingCols && idx === EXTRA_COLUMNS.length - 1,
                })}
              >
                {col.label}
              </th>
            ))}
            {showPhotosCol ? (
              <th
                style={cellStyle({
                  header: true,
                  center: true,
                  lastCol: !onAddJustification,
                })}
              >
                FOTO
              </th>
            ) : null}
            {onAddJustification ? (
              <th style={cellStyle({ header: true, center: true, lastCol: true })}>
                JUST.
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {days.map((day, rowIdx) => {
            const lastRow = rowIdx === days.length - 1;
            const punchDisplays: Array<{ key: PunchSlotKey; value: string }> = [
              { key: 'ent1', value: day.ent1 ?? '—' },
              { key: 'sai1', value: day.sai1 ?? '—' },
              { key: 'ent2', value: day.ent2 ?? '—' },
              { key: 'sai2', value: day.sai2 ?? '—' },
            ];
            const lastPunchCol = false;
            const tone = STATUS_TONE[day.status] ?? STATUS_TONE.DAY_OFF;
            const justification = day.justifications?.[0] ?? null;
            // Dia sem nenhuma batida e coberto por justificativa: o rótulo ocupa
            // as quatro colunas de ponto, como no cartão de referência.
            const justificationSpansPunches =
              Boolean(justification)
              && !day.ent1 && !day.sai1 && !day.ent2 && !day.sai2;

            return (
              <tr key={day.date}>
                {showStatus ? (
                  <td
                    title={`${day.statusLabel}${justification ? ` · ${justification.label}` : ''}`}
                    style={{
                      ...cellStyle({ center: true, lastRow }),
                      background: tone.bg,
                      color: tone.fg,
                      fontWeight: 700,
                    }}
                  >
                    {tone.mark}
                  </td>
                ) : null}
                <td style={cellStyle({ nowrap: true, lastRow })}>
                  {String(day.day).padStart(2, '0')} {day.weekday}
                </td>
                {/* Sem `nowrap`: dias com intervalo trazem duas faixas e precisam quebrar. */}
                <td style={cellStyle({ lastRow })}>{day.previsto}</td>
                {justificationSpansPunches && justification ? (
                  <td
                    colSpan={4}
                    title={justification.typeLabel}
                    style={{
                      ...cellStyle({
                        center: true,
                        lastRow,
                        lastCol: lastPunchCol,
                      }),
                      background: justification.abona ? '#eff6ff' : '#fef2f2',
                      color: justification.abona ? '#1e40af' : '#991b1b',
                      fontWeight: 600,
                    }}
                  >
                    {justification.label}
                    {justification.hasFile ? ' 📎' : ''}
                  </td>
                ) : (
                  punchDisplays.map(({ key, value }, punchIdx) => (
                  <EditablePunchCell
                    key={`${day.date}-${key}`}
                    display={value}
                    editable={editable}
                    busy={savingKey === `${day.date}:${key}` || savingKey === day.date}
                    style={cellStyle({
                      center: true,
                      nowrap: true,
                      lastRow,
                      lastCol: lastPunchCol && punchIdx === punchDisplays.length - 1,
                      editable,
                    })}
                    onSave={async (nextValue) => {
                      if (!onPunchEdit) return;
                      const slots = applySlotEdit(dayToPunchSlots(day), key, nextValue);
                      await onPunchEdit({ date: day.date, slot: key, value: nextValue, slots });
                    }}
                  />
                  ))
                )}
                <EditableDurationCell
                  minutes={day.extraDiurnaMinutes ?? 0}
                  editable={editable}
                  busy={savingKey === `${day.date}:extraDiurna` || savingKey === day.date}
                  style={cellStyle({ center: true, nowrap: true, lastRow, editable })}
                  onSave={async (extraDiurnaMinutes) => {
                    if (!onExtrasEdit) return;
                    await onExtrasEdit({
                      date: day.date,
                      extraDiurnaMinutes,
                      extraNoturnaMinutes: day.extraNoturnaMinutes ?? 0,
                    });
                  }}
                />
                <EditableDurationCell
                  minutes={day.extraNoturnaMinutes ?? 0}
                  editable={editable}
                  busy={savingKey === `${day.date}:extraNoturna` || savingKey === day.date}
                  style={cellStyle({ center: true, nowrap: true, lastRow, editable })}
                  onSave={async (extraNoturnaMinutes) => {
                    if (!onExtrasEdit) return;
                    await onExtrasEdit({
                      date: day.date,
                      extraDiurnaMinutes: day.extraDiurnaMinutes ?? 0,
                      extraNoturnaMinutes,
                    });
                  }}
                />
                <td
                  style={{
                    ...cellStyle({
                      center: true,
                      nowrap: true,
                      lastRow,
                      lastCol: !hasTrailingCols,
                    }),
                    color: (day.bancoMinutes ?? 0) < 0 ? '#991b1b' : undefined,
                    fontWeight: (day.bancoMinutes ?? 0) < 0 ? 700 : undefined,
                  }}
                  title="Diferença entre as horas batidas e a carga prevista do dia"
                >
                  {formatSignedDurationHm(day.bancoMinutes) || '—'}
                </td>
                {showPhotosCol ? (
                  <td
                    style={cellStyle({
                      center: true,
                      lastCol: !onAddJustification,
                      lastRow,
                    })}
                  >
                    {day.hasPhotos ? (
                      <button
                        type="button"
                        onClick={() => onViewPhotos?.(day.date)}
                        title="Ver fotos do ponto"
                        style={{
                          border: '1px solid #94a3b8',
                          background: '#f8fafc',
                          borderRadius: 4,
                          padding: '1px 6px',
                          fontSize: 9,
                          fontWeight: 600,
                          cursor: 'pointer',
                          color: '#0f172a',
                        }}
                      >
                        Ver
                      </button>
                    ) : (
                      ''
                    )}
                  </td>
                ) : null}
                {onAddJustification ? (
                  <td style={cellStyle({ center: true, lastCol: true, lastRow })}>
                    <button
                      type="button"
                      onClick={() => onAddJustification(day.date)}
                      title="Lançar atestado / justificativa neste dia"
                      style={{
                        border: '1px solid #94a3b8',
                        background: justification ? '#dbeafe' : '#f8fafc',
                        borderRadius: 4,
                        padding: '1px 6px',
                        fontSize: 9,
                        fontWeight: 600,
                        cursor: 'pointer',
                        color: '#0f172a',
                      }}
                    >
                      {justification ? 'Ver' : '+'}
                    </button>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>

      <div
        style={{
          marginTop: 8,
          borderTop: '1px solid #222',
          paddingTop: 6,
          fontSize: 9,
        }}
      >
        <div style={{ marginBottom: 4, fontWeight: 700 }}>
          Totais do mês — HE diurna {formatDurationHm(monthTotals.extraDiurna) || '00:00'}
          {' · '}
          HE noturna {formatDurationHm(monthTotals.extraNoturna) || '00:00'}
          {' · '}
          Banco{' '}
          <span style={{ color: monthTotals.banco < 0 ? '#991b1b' : undefined }}>
            {formatSignedDurationHm(monthTotals.banco) || '00:00'}
          </span>
        </div>
        <div style={{ color: '#444' }}>
          (M) = App móvel. O banco é a diferença para a carga do dia: se a jornada fecha, o saldo zera. A hora extra diurna e a noturna são lançadas à mão
          {editable ? ', em HH:mm' : ''}.
        </div>
      </div>
    </div>
  );
}
