'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { PageHeader, Button } from '@/components/ui';
import { PageLoader } from '@/components/brand-loader';
import { TimeClockBoard } from '@/components/schedules/time-clock-board';
import { TimeClockLogPanel } from '@/components/schedules/time-clock-log-panel';
import { refreshStoredUser } from '@/lib/api';
import type { AuthUser } from '@gas-erp/shared';

type ReportFocus = { storeId?: string; userId?: string };

export default function StoreTimeClockLogPage() {
  const params = useParams();
  const storeId = String(params.storeId);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [report, setReport] = useState<ReportFocus | null>(null);

  useEffect(() => {
    void refreshStoredUser().then((u) => setUser(u));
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
          key={`${report.userId ?? 'all'}`}
          user={user}
          storeId={storeId}
          showRoleTabs
          initialUserId={report.userId}
          backHref={`/store/${storeId}/schedules`}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Cartão de ponto"
        subtitle="Status da equipe hoje nesta unidade."
        action={
          <Link
            href={`/store/${storeId}/schedules`}
            className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
          >
            Escalas
          </Link>
        }
      />
      <TimeClockBoard
        storeId={storeId}
        onOpenReport={(focus) => setReport({ storeId, userId: focus?.userId })}
      />
    </>
  );
}
