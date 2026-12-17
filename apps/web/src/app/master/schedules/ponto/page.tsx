'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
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

export default function MasterTimeClockLogPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const reportOpen = searchParams.get('view') === 'relatorio';
  const reportStoreId = searchParams.get('storeId') || undefined;
  const reportUserId = searchParams.get('userId') || undefined;
  const [user, setUser] = useState<AuthUser | null>(null);
  const [stores, setStores] = useState<Store[]>([]);

  function openReport(focus?: { storeId?: string; userId?: string }) {
    const params = new URLSearchParams();
    params.set('view', 'relatorio');
    if (focus?.storeId) params.set('storeId', focus.storeId);
    if (focus?.userId) params.set('userId', focus.userId);
    router.push(`${pathname}?${params.toString()}`);
  }

  function closeReport() {
    router.back();
  }

  useEffect(() => {
    void refreshStoredUser().then((u) => setUser(u));
    void api<Store[]>('/stores', {}, getToken()).then(setStores).catch(() => setStores([]));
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
          key={`${reportStoreId ?? 'all'}-${reportUserId ?? 'all'}`}
          user={user}
          stores={stores}
          showStoreFilter
          showRoleTabs
          initialStoreId={reportStoreId}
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
      <TimeClockBoard onOpenReport={(focus) => openReport(focus)} />
    </>
  );
}
