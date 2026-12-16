'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PageHeader, Button } from '@/components/ui';
import { PageLoader } from '@/components/brand-loader';
import { TimeClockBoard } from '@/components/schedules/time-clock-board';
import { TimeClockLogPanel } from '@/components/schedules/time-clock-log-panel';
import { api, getToken, refreshStoredUser } from '@/lib/api';
import type { AuthUser } from '@gas-erp/shared';

interface Store {
  id: string;
  name: string;
}

type ReportFocus = { storeId?: string; userId?: string };

export default function MasterTimeClockLogPage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [stores, setStores] = useState<Store[]>([]);
  const [report, setReport] = useState<ReportFocus | null>(null);

  useEffect(() => {
    void refreshStoredUser().then((u) => setUser(u));
    void api<Store[]>('/stores', {}, getToken()).then(setStores).catch(() => setStores([]));
  }, []);

  if (!user) return <PageLoader label="Carregando…" />;

  if (report) {
    return (
      <>
        <PageHeader
          title="Relatório de ponto"
          subtitle="Cartões do mês. A escala e as batidas ficam nesta visão."
          action={
            <Button type="button" variant="secondary" onClick={() => setReport(null)}>
              Voltar ao painel
            </Button>
          }
        />
        <TimeClockLogPanel
          key={`${report.storeId ?? 'all'}-${report.userId ?? 'all'}`}
          user={user}
          stores={stores}
          showStoreFilter
          showRoleTabs
          initialStoreId={report.storeId}
          initialUserId={report.userId}
          backHref="/master/schedules"
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Cartão de ponto"
        subtitle="Status da equipe hoje, por unidade."
        action={
          <Link
            href="/master/schedules"
            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
          >
            Escalas
          </Link>
        }
      />
      <TimeClockBoard onOpenReport={(focus) => setReport(focus ?? {})} />
    </>
  );
}
