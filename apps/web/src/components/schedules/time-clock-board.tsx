'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bike, ChevronRight, RefreshCw, Store, Users } from 'lucide-react';
import { api, getToken } from '@/lib/api';
import { Alert, Button } from '@/components/ui';
import { PageLoader } from '@/components/brand-loader';
import { cn } from '@/lib/utils';

type BoardStatus =
  | 'off'
  | 'vacation'
  | 'leave'
  | 'waiting'
  | 'late'
  | 'active'
  | 'break'
  | 'left';

type BoardEmployee = {
  id: string;
  name: string;
  role: string;
  roleLabel: string;
  gender: 'FEMALE' | 'MALE' | null;
  group: 'attendant' | 'driver';
  status: BoardStatus;
  statusLabel: string;
  detail: string | null;
};

type BoardStore = {
  id: string;
  name: string;
  open: boolean;
  employees: BoardEmployee[];
  counts: { total: number; onDuty: number; active: number; off: number; late: number };
};

type BoardResponse = {
  date: string;
  updatedAt: string;
  stores: BoardStore[];
  totals: { employees: number; onDuty: number; active: number; off: number; late: number };
};

const LIT: BoardStatus[] = ['waiting', 'late', 'active', 'break'];

/** Arquivo em public/time-clock/avatars/{papel}/{sexo}/{status}.png */
const AVATAR_FILE: Record<BoardStatus, string> = {
  active: 'ativo',
  waiting: 'aguardando',
  late: 'atrasado',
  break: 'intervalo',
  left: 'encerrou',
  off: 'folga',
  vacation: 'ferias',
  leave: 'atestado',
};

function avatarSrc(employee: BoardEmployee): string {
  const role = employee.group === 'driver' ? 'entregador' : 'atendente';
  const gender = employee.gender === 'FEMALE' ? 'feminino' : 'masculino';
  return `/time-clock/avatars/${role}/${gender}/${AVATAR_FILE[employee.status]}.png`;
}

const PILL: Record<BoardStatus, string> = {
  active: 'bg-emerald-100 text-emerald-800',
  break: 'bg-sky-100 text-sky-800',
  late: 'bg-amber-100 text-amber-800',
  waiting: 'bg-orange-50 text-orange-800',
  left: 'bg-slate-100 text-slate-600',
  off: 'bg-slate-100 text-slate-500',
  vacation: 'bg-violet-50 text-violet-700',
  leave: 'bg-amber-50 text-amber-700',
};

function personLabel(name: string): string {
  const parts = name.split(' - ');
  const cleaned = (parts.length > 1 ? parts.slice(1).join(' - ') : name).trim();
  return cleaned || name;
}

function formatUpdated(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const time = date.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  });
  const age = Date.now() - date.getTime();
  if (age >= 0 && age < 60_000) return `Atualizado agora · ${time}`;
  return `Atualizado às ${time}`;
}

function PersonGlyph({
  group,
  status,
}: {
  group: 'attendant' | 'driver';
  status: BoardStatus;
}) {
  const dim = status === 'off' || status === 'vacation' || status === 'leave';
  const shirt = dim ? '#cbd5e1' : group === 'driver' ? '#1c140c' : '#fb5e13';
  const skin = dim ? '#e2e8f0' : '#f6d3b4';
  const hair = dim ? '#94a3b8' : '#3b2a22';
  const eye = dim ? '#94a3b8' : '#3b2a22';
  return (
    <svg viewBox="0 0 72 72" className="h-16 w-16" aria-hidden>
      <circle cx="36" cy="36" r="34" fill={dim ? '#f8fafc' : '#fff7f2'} />
      <path d="M16 68c4-16 12-24 20-24s16 8 20 24" fill={shirt} />
      <circle cx="36" cy="32" r="12" fill={skin} />
      {group === 'driver' ? (
        <>
          <path d="M24 28c1-10 6-14 12-14s11 4 12 14" fill={hair} />
          <path d="M18 28h36v4H18z" fill="#475569" />
        </>
      ) : (
        <path d="M24 32c0-11 5-16 12-16s12 5 12 16c-3 2-7 3-12 3s-9-1-12-3z" fill={hair} />
      )}
      <circle cx="32" cy="33" r="1.3" fill={eye} />
      <circle cx="41" cy="33" r="1.3" fill={eye} />
      <path d="M32 38c1.4 1.2 3 1.6 4.5 1.6S39.6 39.2 41 38" fill="none" stroke={eye} strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

function EmployeeFigure({
  employee,
  onOpen,
}: {
  employee: BoardEmployee;
  onOpen: () => void;
}) {
  const lit = LIT.includes(employee.status);
  const label = personLabel(employee.name);
  const [photoFailed, setPhotoFailed] = useState(false);
  const src = avatarSrc(employee);

  useEffect(() => {
    setPhotoFailed(false);
  }, [src]);

  return (
    <button
      type="button"
      onClick={onOpen}
      title={`${employee.name} · ${employee.roleLabel} · ${employee.statusLabel}${employee.detail ? ` · ${employee.detail}` : ''}`}
      className={cn(
        'flex w-[104px] flex-col items-center gap-1 rounded-2xl px-1 py-2 text-center transition',
        'hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
        lit ? 'opacity-100' : 'opacity-60',
      )}
    >
      <span
        className={cn(
          'relative rounded-full',
          employee.status === 'active' && 'shadow-[0_0_0_3px_#34d399]',
          employee.status === 'break' && 'shadow-[0_0_0_3px_#7dd3fc]',
          employee.status === 'late' && 'shadow-[0_0_0_3px_#fbbf24]',
          employee.status === 'waiting' && 'shadow-[0_0_0_3px_#fdba74]',
        )}
      >
        {photoFailed ? (
          <PersonGlyph group={employee.group} status={employee.status} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt=""
            className="h-16 w-16 rounded-full object-cover"
            onError={() => setPhotoFailed(true)}
          />
        )}
        {employee.status === 'active' ? (
          <span className="absolute right-0 top-0 h-3.5 w-3.5 rounded-full border-2 border-white bg-emerald-500" />
        ) : null}
        {employee.status === 'late' ? (
          <span className="absolute right-0 top-0 h-3.5 w-3.5 rounded-full border-2 border-white bg-amber-500" />
        ) : null}
      </span>
      <span className="line-clamp-2 min-h-[2rem] text-[11px] font-semibold leading-tight text-coal">
        {label}
      </span>
      <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-semibold', PILL[employee.status])}>
        {employee.statusLabel}
      </span>
      <span className="min-h-[14px] text-[10px] text-slate-500">{employee.detail ?? '—'}</span>
    </button>
  );
}

function RoleRow({
  title,
  icon,
  people,
  storeId,
  onOpenReport,
}: {
  title: string;
  icon: 'attendant' | 'driver';
  people: BoardEmployee[];
  storeId: string;
  onOpenReport: (focus: { storeId: string; userId?: string }) => void;
}) {
  if (people.length === 0) return null;
  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {icon === 'driver' ? <Bike className="h-3.5 w-3.5" /> : <Users className="h-3.5 w-3.5" />}
        {title}
        <span className="font-medium text-slate-400">{people.length}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {people.map((employee) => (
          <EmployeeFigure
            key={employee.id}
            employee={employee}
            onOpen={() => onOpenReport({ storeId, userId: employee.id })}
          />
        ))}
      </div>
    </div>
  );
}

export function TimeClockBoard({
  storeId,
  onOpenReport,
}: {
  storeId?: string;
  onOpenReport: (focus?: { storeId?: string; userId?: string }) => void;
}) {
  const [data, setData] = useState<BoardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (storeId) params.set('storeId', storeId);
      const query = params.toString();
      const res = await api<BoardResponse>(
        `/time-clock/board${query ? `?${query}` : ''}`,
        {},
        getToken(),
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar o painel de ponto');
      if (!silent) setData(null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [storeId]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void load(true);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (loading && !data) return <PageLoader label="Carregando equipe…" />;

  const totals = data?.totals;
  const activeShare = totals && totals.employees > 0
    ? Math.round((totals.active / totals.employees) * 100)
    : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Quem trabalha hoje fica em evidência. Folga, férias e atestado ficam apagados.
          {data ? <span className="ml-2 text-slate-400">{formatUpdated(data.updatedAt)}</span> : null}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => void load(true)}
            disabled={refreshing}
          >
            <RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />
            Atualizar
          </Button>
          <Button type="button" onClick={() => onOpenReport()}>
            Relatório
          </Button>
        </div>
      </div>

      {error ? <Alert>{error}</Alert> : null}

      {totals ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Total da rede
              </div>
              <div className="mt-1 text-2xl font-bold text-coal">{totals.employees}</div>
              <div className="text-xs text-slate-500">funcionários</div>
            </div>
            <div>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Em atividade
              </div>
              <div className="mt-1 text-2xl font-bold text-emerald-700">
                {totals.active}
                <span className="ml-2 text-sm font-semibold text-emerald-600">{activeShare}%</span>
              </div>
              <div className="text-xs text-slate-500">com o ponto aberto</div>
            </div>
            <div>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Na escala hoje
              </div>
              <div className="mt-1 text-2xl font-bold text-coal">{totals.onDuty}</div>
              <div className="text-xs text-slate-500">incluindo quem ainda não chegou</div>
            </div>
            <div>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Folga e atrasos
              </div>
              <div className="mt-1 text-2xl font-bold text-coal">
                {totals.off}
                <span className="ml-3 text-lg font-semibold text-amber-700">{totals.late}</span>
              </div>
              <div className="text-xs text-slate-500">de folga · atrasados sem 1º ponto</div>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3 text-[11px] text-slate-600">
            <span className={cn('rounded-full px-2 py-0.5 font-semibold', PILL.active)}>Em atividade</span>
            <span className={cn('rounded-full px-2 py-0.5 font-semibold', PILL.late)}>Atrasado</span>
            <span className={cn('rounded-full px-2 py-0.5 font-semibold', PILL.waiting)}>Aguardando</span>
            <span className={cn('rounded-full px-2 py-0.5 font-semibold', PILL.break)}>Intervalo</span>
            <span className={cn('rounded-full px-2 py-0.5 font-semibold', PILL.left)}>Encerrou</span>
            <span className={cn('rounded-full px-2 py-0.5 font-semibold', PILL.off)}>Folga</span>
          </div>
        </section>
      ) : null}

      {data && data.stores.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
          Nenhuma unidade ativa para exibir.
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-2">
        {data?.stores.map((store) => {
          const attendants = store.employees.filter((e) => e.group === 'attendant');
          const drivers = store.employees.filter((e) => e.group === 'driver');
          return (
            <article
              key={store.id}
              className={cn(
                'overflow-hidden rounded-2xl border bg-white shadow-sm',
                store.open
                  ? 'border-emerald-300 shadow-[0_0_0_3px_rgba(16,185,129,0.12)]'
                  : 'border-slate-200',
              )}
            >
              <header
                className={cn(
                  'flex items-center gap-3 px-4 py-3',
                  store.open ? 'bg-emerald-50' : 'bg-slate-50',
                )}
              >
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-white text-coal shadow-sm">
                  <Store className="h-5 w-5" />
                </span>
                <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-coal">
                  {store.name}
                </h2>
                <span
                  className={cn(
                    'rounded-full px-2.5 py-1 text-xs font-semibold',
                    store.open ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600',
                  )}
                >
                  {store.open ? 'Aberta' : 'Fechada'}
                </span>
                <button
                  type="button"
                  className="grid h-9 w-9 place-items-center rounded-lg text-slate-500 hover:bg-white hover:text-coal"
                  aria-label={`Abrir relatório de ${store.name}`}
                  onClick={() => onOpenReport({ storeId: store.id })}
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              </header>

              <div className="space-y-3 px-3 py-3">
                {store.employees.length === 0 ? (
                  <p className="px-2 py-6 text-center text-sm text-slate-500">
                    Nenhum funcionário vinculado.
                  </p>
                ) : (
                  <>
                    <RoleRow
                      title="Atendentes"
                      icon="attendant"
                      people={attendants}
                      storeId={store.id}
                      onOpenReport={onOpenReport}
                    />
                    <RoleRow
                      title="Entregadores"
                      icon="driver"
                      people={drivers}
                      storeId={store.id}
                      onOpenReport={onOpenReport}
                    />
                  </>
                )}
              </div>

              <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 px-4 py-3 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5" />
                  {store.counts.total} {store.counts.total === 1 ? 'funcionário' : 'funcionários'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  {store.counts.onDuty} na escala
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-slate-300" />
                  {store.counts.off} de folga
                </span>
                {store.counts.late > 0 ? (
                  <span className="inline-flex items-center gap-1.5 text-amber-700">
                    <span className="h-2 w-2 rounded-full bg-amber-500" />
                    {store.counts.late} atrasado{store.counts.late === 1 ? '' : 's'}
                  </span>
                ) : null}
              </footer>
            </article>
          );
        })}
      </div>
    </div>
  );
}
