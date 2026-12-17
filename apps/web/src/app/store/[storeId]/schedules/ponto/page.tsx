'use client';

import { useEffect, useState } from 'react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { PageHeader, Button } from '@/components/ui';
import { PageLoader } from '@/components/brand-loader';
import { TimeClockBoard } from '@/components/schedules/time-clock-board';
import { TimeClockLogPanel } from '@/components/schedules/time-clock-log-panel';
import { refreshStoredUser } from '@/lib/api';
import type { AuthUser } from '@gas-erp/shared';

export default function StoreTimeClockLogPage() {
  const params = useParams();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const storeId = String(params.storeId);
  const reportOpen = searchParams.get('view') === 'relatorio';
  const reportUserId = searchParams.get('userId') || undefined;
  const [user, setUser] = useState<AuthUser | null>(null);

  function openReport(focus?: { storeId?: string; userId?: string }) {
    const query = new URLSearchParams();
    query.set('view', 'relatorio');
    if (focus?.userId) query.set('userId', focus.userId);
    router.push(`${pathname}?${query.toString()}`);
  }

  function closeReport() {
    router.back();
  }

  useEffect(() => {
    void refreshStoredUser().then((u) => setUser(u));
  }, []);

  if (!user) return <PageLoader label="Carregando…" />;

  if (reportOpen) {
    return (
      <>
        <PageHeader
          title="Relatório de ponto"
          subtitle="Cartões do mês. A escala e as batidas ficam nesta visão."
          action={
            <Button type="button" variant="secondary" onClick={closeReport}>
              Voltar ao painel
            </Button>
          }
        />
        <TimeClockLogPanel
          key={reportUserId ?? 'all'}
          user={user}
          storeId={storeId}
          showRoleTabs
          initialUserId={reportUserId}
          onBack={closeReport}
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
        onOpenReport={(focus) => openReport(focus)}
      />
    </>
  );
}
