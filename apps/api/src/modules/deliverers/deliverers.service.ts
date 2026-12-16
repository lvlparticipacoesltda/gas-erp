import { Injectable, NotFoundException, ForbiddenException, ConflictException, BadRequestException, Logger } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { Prisma } from '@gas-erp/database';
import { DeliveryStatus } from '@gas-erp/database';
import { PrismaService } from '../../prisma/prisma.service';
import { createDelivererSchema, deliveryRouteQuerySchema, registerPushTokenSchema, updateDelivererSchema, updateDelivererPositionSchema, DELIVERER_POSITION_STALE_MS, DELIVERER_POSITION_LIVE_MS, canManageDeliverers, canToggleDelivererAvailability, delivererSuggestQuerySchema, haversineDistanceMeters, isDelivererAssignableForSale } from '@gas-erp/shared';
import { AuthUser } from '@gas-erp/shared';
import { assertSharedStoreAccess, assertStoreAccess, assertScreenPermission } from '../../common/guards';
import { syncUserStoresForDeliverer } from '../../common/deliverer-store-sync';
import { getDelivererTimeClockStatuses } from '../../common/utils/deliverer-time-clock';
import { isTimeClockDeliveryBlockEnabled } from '../../common/utils/time-clock-policy';
import { AuditService } from '../../common/audit/audit.service';
import { GeocodingService } from '../../common/geocoding/geocoding.service';
import { RoutingService } from '../../common/routing/routing.service';

function buildDeliveryAddress(sale: {
  deliveryStreet: string | null;
  deliveryNumber: string | null;
  deliveryComplement: string | null;
  deliveryNeighborhood: string | null;
  deliveryCity: string | null;
  deliveryState: string | null;
  deliveryLandmark: string | null;
}): string | null {
  const parts: string[] = [];
  const streetLine = [sale.deliveryStreet, sale.deliveryNumber].filter(Boolean).join(', ');
  if (streetLine) parts.push(streetLine);
  if (sale.deliveryComplement) parts.push(sale.deliveryComplement);
  if (sale.deliveryNeighborhood) parts.push(sale.deliveryNeighborhood);
  const cityLine = [sale.deliveryCity, sale.deliveryState].filter(Boolean).join(' - ');
  if (cityLine) parts.push(cityLine);
  if (sale.deliveryLandmark) parts.push(`Ref.: ${sale.deliveryLandmark}`);
  return parts.length ? parts.join(', ') : null;
}

function buildStoreAddress(store: {
  street: string | null;
  number: string | null;
  complement: string | null;
  neighborhood: string | null;
  city: string | null;
  state: string | null;
  zipCode: string | null;
  landmark: string | null;
  address: string | null;
}): string | null {
  const parts: string[] = [];
  const streetLine = [store.street, store.number].filter(Boolean).join(', ');
  if (streetLine) parts.push(streetLine);
  if (store.complement) parts.push(store.complement);
  if (store.neighborhood) parts.push(store.neighborhood);
  const cityLine = [store.city, store.state].filter(Boolean).join(' - ');
  if (cityLine) parts.push(cityLine);
  if (store.zipCode) parts.push(store.zipCode);
  if (store.landmark) parts.push(`Ref.: ${store.landmark}`);
  if (parts.length) return parts.join(', ');
  return store.address?.trim() || null;
}

@Injectable()
export class DeliverersService {
  private readonly logger = new Logger(DeliverersService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private geocoding: GeocodingService,
    private routing: RoutingService,
  ) {}

  private readonly include = {
    user: {
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        active: true,
        cpf: true,
        pis: true,
        admittedAt: true,
        jobTitle: true,
        gender: true,
      },
    },
    stores: { include: { store: true } },
  } as const;

  async findAll(user: AuthUser, storeId?: string) {
    if (storeId) assertStoreAccess(user, storeId);

    const where = storeId
      ? { stores: { some: { storeId, store: { organizationId: user.organizationId } } } }
      : user.role === 'ORG_MASTER'
        ? { stores: { some: { store: { organizationId: user.organizationId } } } }
        : { stores: { some: { storeId: { in: user.storeIds } } } };

    const rows = await this.prisma.deliverer.findMany({
      where,
      include: {
        ...this.include,
        _count: {
          select: {
            deliveries: { where: { status: 'PENDING' } },
          },
        },
      },
      orderBy: { user: { name: 'asc' } },
    });

    // O ponto é batido por unidade; sem `storeId` não há um cartão único a apurar
    // e o campo fica indefinido (não bloqueia).
    const timeClockStatuses = storeId
      ? await getDelivererTimeClockStatuses(
          this.prisma,
          rows.map((row) => row.userId),
          storeId,
        )
      : null;

    return rows.map(({ _count, ...deliverer }) => ({
      ...deliverer,
      pendingDeliveryCount: _count.deliveries,
      timeClockStatus: timeClockStatuses?.get(deliverer.userId) ?? null,
      timeClockEnforced: isTimeClockDeliveryBlockEnabled(),
    }));
  }

  async suggestDeliverers(user: AuthUser, query: unknown) {
    const params = delivererSuggestQuerySchema.parse(query);
    assertStoreAccess(user, params.storeId);

    let lat = params.latitude;
    let lng = params.longitude;
    let destination: { latitude: number; longitude: number; displayName?: string } | null = null;

    if (lat != null && lng != null) {
      destination = { latitude: lat, longitude: lng };
    } else if (params.deliveryStreet && params.deliveryCity && params.deliveryState) {
      const geo = await this.geocoding.geocodeAddress(
        {
          street: params.deliveryStreet,
          number: params.deliveryNumber,
          neighborhood: params.deliveryNeighborhood,
          city: params.deliveryCity,
          state: params.deliveryState,
        },
        { purpose: 'suggest' },
      );
      if (geo) {
        lat = geo.latitude;
        lng = geo.longitude;
        destination = geo;
      }
    }

    const deliverers = await this.findAll(user, params.storeId);
    const now = Date.now();

    const suggestions = deliverers
      .map((d) => {
        const { assignable, reason } = isDelivererAssignableForSale(
          {
            status: d.status,
            user: d.user,
            pendingDeliveryCount: d.pendingDeliveryCount,
            availableStoreId: d.availableStoreId,
            timeClockStatus: d.timeClockStatus,
            timeClockEnforced: d.timeClockEnforced,
          },
          params.storeId,
        );

        let distanceMeters: number | null = null;
        let stale = true;
        let lastSeenAt: string | null = null;

        const deliverer = d as typeof d & {
          lastLatitude?: number | null;
          lastLongitude?: number | null;
          lastSeenAt?: Date | null;
        };

        if (
          lat != null
          && lng != null
          && deliverer.lastLatitude != null
          && deliverer.lastLongitude != null
          && deliverer.lastSeenAt
        ) {
          lastSeenAt = deliverer.lastSeenAt.toISOString();
          stale = now - deliverer.lastSeenAt.getTime() > DELIVERER_POSITION_STALE_MS;
          if (!stale) {
            distanceMeters = haversineDistanceMeters(
              lat,
              lng,
              deliverer.lastLatitude,
              deliverer.lastLongitude,
            );
          }
        }

        return {
          delivererId: d.id,
          name: d.user.name,
          status: d.status,
          distanceMeters,
          lastSeenAt,
          stale,
          assignable,
          assignableReason: reason,
        };
      })
      .sort((a, b) => {
        if (a.assignable !== b.assignable) return a.assignable ? -1 : 1;
        if (a.distanceMeters == null && b.distanceMeters == null) {
          return a.name.localeCompare(b.name, 'pt-BR');
        }
        if (a.distanceMeters == null) return 1;
        if (b.distanceMeters == null) return -1;
        return a.distanceMeters - b.distanceMeters;
      });

    return { destination, suggestions };
  }

  async getPositions(user: AuthUser, storeId?: string) {
    assertScreenPermission(user, 'store.deliverers.map');

    const orgId = user.organizationId;
    const saleSelect = {
      storeId: true,
      store: { select: { id: true, name: true } },
      deliveryStreet: true,
      deliveryNumber: true,
      deliveryComplement: true,
      deliveryNeighborhood: true,
      deliveryCity: true,
      deliveryState: true,
      deliveryLandmark: true,
      customer: { select: { name: true } },
    } as const;

    let where: Prisma.DelivererWhereInput;
    let deliveriesWhere: Prisma.DeliveryWhereInput;

    if (storeId) {
      assertStoreAccess(user, storeId);
      const store = await this.prisma.store.findFirst({
        where: { id: storeId, organizationId: orgId },
      });
      if (!store) throw new NotFoundException('Loja não encontrada');

      where = {
        user: { active: true },
        OR: [
          {
            status: { not: 'OFFLINE' },
            availableStoreId: storeId,
            stores: { some: { storeId, store: { organizationId: orgId } } },
          },
          // Rotas desta unidade: só entra se disponível aqui, ainda sem unidade,
          // ou com rota IN_PROGRESS nesta loja (mesmo disponível em outra).
          {
            AND: [
              {
                deliveries: {
                  some: {
                    status: { in: ['PENDING', 'IN_PROGRESS'] },
                    sale: { storeId, store: { organizationId: orgId } },
                  },
                },
              },
              {
                OR: [
                  { availableStoreId: storeId },
                  { availableStoreId: null },
                  {
                    deliveries: {
                      some: {
                        status: 'IN_PROGRESS',
                        sale: { storeId, store: { organizationId: orgId } },
                      },
                    },
                  },
                ],
              },
            ],
          },
        ],
      };
      deliveriesWhere = {
        status: { in: ['PENDING', 'IN_PROGRESS'] },
        sale: { storeId, store: { organizationId: orgId } },
      };
    } else {
      if (user.role !== 'ORG_MASTER' && user.role !== 'PLATFORM_ADMIN') {
        throw new ForbiddenException('Informe a loja (storeId) para consultar o mapa');
      }

      where = {
        user: { active: true },
        stores: { some: { store: { organizationId: orgId } } },
        OR: [
          {
            status: { not: 'OFFLINE' },
            availableStoreId: { not: null },
          },
          {
            deliveries: {
              some: {
                status: { in: ['PENDING', 'IN_PROGRESS'] },
                sale: { store: { organizationId: orgId } },
              },
            },
          },
        ],
      };
      deliveriesWhere = {
        status: { in: ['PENDING', 'IN_PROGRESS'] },
        sale: { store: { organizationId: orgId } },
      };
    }

    const deliverers = await this.prisma.deliverer.findMany({
      where,
      include: {
        user: { select: { name: true } },
        stores: { include: { store: { select: { id: true, name: true } } } },
        deliveries: {
          where: deliveriesWhere,
          select: {
            id: true,
            status: true,
            startedAt: true,
            createdAt: true,
            sale: { select: saleSelect },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { user: { name: 'asc' } },
    });

    if (deliverers.length === 0) return [];

    const delivererIds = deliverers.map((d) => d.id);
    const latestPoints = await this.prisma.$queryRaw<
      Array<{
        delivererId: string;
        latitude: number;
        longitude: number;
        recordedAt: Date;
        deliveryId: string;
        deliveryStatus: string;
      }>
    >`
      SELECT DISTINCT ON (d."delivererId")
        d."delivererId" AS "delivererId",
        tp.latitude,
        tp.longitude,
        tp."recordedAt" AS "recordedAt",
        d.id AS "deliveryId",
        d.status::text AS "deliveryStatus"
      FROM "DeliveryTrackingPoint" tp
      INNER JOIN "Delivery" d ON d.id = tp."deliveryId"
      WHERE d."delivererId" IN (${Prisma.join(delivererIds)})
        AND d.status = 'IN_PROGRESS'
      ORDER BY d."delivererId", tp."recordedAt" DESC
    `;

    const pointByDeliverer = new Map(latestPoints.map((p) => [p.delivererId, p]));
    const now = Date.now();

    // O mapa mostrava "disponível" para quem a tela de venda recusava por causa
    // do ponto, e o atendente ficava sem entender a lista vazia. Aqui o status do
    // cartão viaja junto para as duas telas contarem a mesma história.
    const timeClockStatuses = storeId
      ? await getDelivererTimeClockStatuses(
          this.prisma,
          deliverers.map((d) => d.userId),
          storeId,
        )
      : null;

    return deliverers.map((deliverer) => {
      const trackingFallback = pointByDeliverer.get(deliverer.id);
      const scopedDeliveries = deliverer.deliveries;
      const activeDelivery = scopedDeliveries.find((d) => d.status === 'IN_PROGRESS');
      const pendingDeliveriesRaw = scopedDeliveries.filter((d) => d.status === 'PENDING');
      const hasActiveDelivery = !!activeDelivery;

      const delivererStatus = hasActiveDelivery
        ? 'ON_DELIVERY'
        : deliverer.status === 'ON_DELIVERY'
          ? 'AVAILABLE'
          : deliverer.status;

      const deliveryId = activeDelivery?.id ?? null;
      const deliveryStatus = activeDelivery?.status ?? null;
      const customerName = activeDelivery?.sale.customer?.name ?? null;
      const deliveryAddress = activeDelivery ? buildDeliveryAddress(activeDelivery.sale) : null;
      const deliveryStoreId = activeDelivery?.sale.storeId ?? null;
      const deliveryStoreName = activeDelivery?.sale.store.name ?? null;

      const pendingDeliveries = pendingDeliveriesRaw.map((delivery) => ({
        id: delivery.id,
        assignedAt: delivery.createdAt.toISOString(),
        customerName: delivery.sale.customer?.name ?? null,
        deliveryAddress: buildDeliveryAddress(delivery.sale),
        storeId: delivery.sale.storeId,
        storeName: delivery.sale.store.name,
      }));

      const stores = deliverer.stores.map((s) => ({
        id: s.store.id,
        name: s.store.name,
      }));

      const availableStoreId = deliverer.availableStoreId;

      const deliveryFields = {
        deliveryId,
        deliveryStatus,
        deliveryStoreId,
        deliveryStoreName,
        routeStartedAt: activeDelivery?.startedAt?.toISOString() ?? null,
        customerName,
        deliveryAddress,
        pendingDeliveries,
      };

      const hasPresence =
        deliverer.lastLatitude !== null &&
        deliverer.lastLongitude !== null &&
        deliverer.lastSeenAt !== null;

      const latitude = hasPresence
        ? deliverer.lastLatitude
        : (trackingFallback?.latitude ?? null);
      const longitude = hasPresence
        ? deliverer.lastLongitude
        : (trackingFallback?.longitude ?? null);

      const seenAt = hasPresence
        ? deliverer.lastSeenAt!
        : (trackingFallback?.recordedAt ?? null);

      if (latitude === null || longitude === null || !seenAt) {
        return {
          delivererId: deliverer.id,
          name: deliverer.user.name,
          status: deliverer.status,
          availableStoreId,
          delivererStatus,
          timeClockStatus: timeClockStatuses?.get(deliverer.userId) ?? null,
          timeClockEnforced: isTimeClockDeliveryBlockEnabled(),
          latitude: null,
          longitude: null,
          updatedAt: null,
          lastSeenAt: null,
          stale: true,
          isLive: false,
          batteryLevel: deliverer.batteryLevel,
          batteryCharging: deliverer.batteryCharging,
          ...deliveryFields,
          stores,
        };
      }

      const seenMs = seenAt.getTime();
      const stale = now - seenMs > DELIVERER_POSITION_STALE_MS;
      const isLive = now - seenMs <= DELIVERER_POSITION_LIVE_MS;
      const lastSeenAt = seenAt.toISOString();

      return {
        delivererId: deliverer.id,
        name: deliverer.user.name,
        status: deliverer.status,
        availableStoreId,
        delivererStatus,
        timeClockStatus: timeClockStatuses?.get(deliverer.userId) ?? null,
        timeClockEnforced: isTimeClockDeliveryBlockEnabled(),
        latitude,
        longitude,
        updatedAt: lastSeenAt,
        lastSeenAt,
        stale,
        isLive,
        batteryLevel: deliverer.batteryLevel,
        batteryCharging: deliverer.batteryCharging,
        ...deliveryFields,
        stores,
      };
    });
  }

  async getMe(user: AuthUser) {
    if (user.role !== 'DELIVERER') {
      throw new ForbiddenException('Apenas entregadores podem consultar este perfil');
    }

    const deliverer = await this.prisma.deliverer.findUnique({
      where: { userId: user.id },
      select: {
        id: true,
        status: true,
        deliveries: {
          where: { status: DeliveryStatus.IN_PROGRESS },
          select: { id: true },
          take: 1,
        },
        stores: {
          select: {
            store: {
              select: {
                id: true,
                name: true,
                code: true,
                street: true,
                number: true,
                complement: true,
                neighborhood: true,
                city: true,
                state: true,
                zipCode: true,
                landmark: true,
                latitude: true,
                longitude: true,
                address: true,
                active: true,
              },
            },
          },
        },
      },
    });
    if (!deliverer) throw new NotFoundException('Perfil de entregador não encontrado');

    const hasActiveRoute = deliverer.deliveries.length > 0;
    const sharingLocation = deliverer.status !== 'OFFLINE' || hasActiveRoute;

    const stores = deliverer.stores
      .filter((row) => row.store.active)
      .map((row) => {
        const s = row.store;
        return {
          id: s.id,
          name: s.name,
          code: s.code,
          street: s.street,
          number: s.number,
          complement: s.complement,
          neighborhood: s.neighborhood,
          city: s.city,
          state: s.state,
          zipCode: s.zipCode,
          landmark: s.landmark,
          latitude: s.latitude,
          longitude: s.longitude,
          address: s.address,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

    return {
      id: deliverer.id,
      status: deliverer.status,
      hasActiveRoute,
      sharingLocation,
      stores,
    };
  }

  /** Rota nativa do entregador até uma unidade vinculada (voltar à base). */
  async getStoreRoute(user: AuthUser, storeId: string, query: unknown) {
    if (user.role !== 'DELIVERER') {
      throw new ForbiddenException('Apenas entregadores podem traçar rota até a loja');
    }

    const { originLat, originLng } = deliveryRouteQuerySchema.parse(query);

    const deliverer = await this.prisma.deliverer.findUnique({
      where: { userId: user.id },
      select: {
        stores: {
          where: { storeId },
          select: {
            store: {
              select: {
                id: true,
                name: true,
                active: true,
                street: true,
                number: true,
                complement: true,
                neighborhood: true,
                city: true,
                state: true,
                zipCode: true,
                landmark: true,
                latitude: true,
                longitude: true,
                address: true,
              },
            },
          },
        },
      },
    });
    if (!deliverer) throw new NotFoundException('Perfil de entregador não encontrado');

    const store = deliverer.stores[0]?.store;
    if (!store || !store.active) {
      throw new NotFoundException('Loja não encontrada ou não vinculada ao seu perfil');
    }

    const destAddress = buildStoreAddress(store);
    const destLat = store.latitude;
    const destLng = store.longitude;

    if (
      (destLat == null || destLng == null)
      && !destAddress
    ) {
      throw new NotFoundException(
        'Endereço da loja incompleto. Peça ao master para cadastrar o endereço da unidade.',
      );
    }

    this.logger.log(
      `GET store-route store=${storeId} origin=(${originLat},${originLng}) ` +
        `coords=${destLat != null && destLng != null ? `(${destLat},${destLng})` : 'null'} ` +
        `address="${destAddress ?? '—'}"`,
    );

    const route = await this.routing.getRoute({
      originLat,
      originLng,
      destLat: destLat ?? undefined,
      destLng: destLng ?? undefined,
      destAddress,
    });

    // Directions resolve o endereço com precisão de número; Nominatim às vezes
    // pina só o centroide da rua (~centenas de m). Alinha lat/lng da loja ao destino.
    const resolved = route.destination;
    if (resolved && destAddress) {
      const drift =
        destLat != null && destLng != null
          ? haversineDistanceMeters(
              destLat,
              destLng,
              resolved.latitude,
              resolved.longitude,
            )
          : Number.POSITIVE_INFINITY;
      if (drift > 150) {
        await this.prisma.store.update({
          where: { id: storeId },
          data: {
            latitude: resolved.latitude,
            longitude: resolved.longitude,
          },
        });
        this.logger.warn(
          `Store ${storeId} coords corrigidas via Directions: ` +
            `antes=${destLat != null ? `(${destLat},${destLng})` : 'null'} ` +
            `depois=(${resolved.latitude},${resolved.longitude}) drift=${Math.round(drift)}m`,
        );
      }
    }

    return route;
  }

  async updateMyPosition(user: AuthUser, input: unknown) {
    if (user.role !== 'DELIVERER') {
      throw new ForbiddenException('Apenas entregadores podem atualizar posição');
    }

    const data = updateDelivererPositionSchema.parse(input);
    const deliverer = await this.prisma.deliverer.findUnique({
      where: { userId: user.id },
      include: {
        deliveries: {
          where: { status: DeliveryStatus.IN_PROGRESS },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!deliverer) throw new NotFoundException('Perfil de entregador não encontrado');

    if (deliverer.status === 'OFFLINE' && deliverer.deliveries.length === 0) {
      throw new ForbiddenException(
        'Você está indisponível. A loja pausou o compartilhamento da sua localização.',
      );
    }

    return this.prisma.deliverer.update({
      where: { id: deliverer.id },
      data: {
        lastLatitude: data.latitude,
        lastLongitude: data.longitude,
        lastAccuracy: data.accuracy,
        lastSeenAt: new Date(),
        ...(data.batteryLevel !== undefined ? { batteryLevel: data.batteryLevel } : {}),
        ...(data.batteryCharging !== undefined ? { batteryCharging: data.batteryCharging } : {}),
      },
      select: { id: true, lastSeenAt: true },
    });
  }

  async create(user: AuthUser, input: unknown) {
    const data = createDelivererSchema.parse(input);
    data.storeIds.forEach((storeId) => assertStoreAccess(user, storeId));
    await this.assertStoresInOrg(user, data.storeIds);

    const userId = data.userId ?? (await this.createDelivererUser(user, data));

    const existingDeliverer = await this.prisma.deliverer.findUnique({ where: { userId } });
    if (existingDeliverer) {
      throw new ConflictException('Este usuário já está cadastrado como entregador.');
    }

    const created = await this.prisma.deliverer.create({
      data: {
        userId,
        status: data.status ?? 'AVAILABLE',
        availableStoreId:
          (data.status ?? 'AVAILABLE') === 'OFFLINE'
            ? null
            : data.storeIds.length === 1
              ? data.storeIds[0]
              : null,
        defaultStoreId: data.defaultStoreId ?? data.storeIds[0],
        stores: { create: data.storeIds.map((storeId) => ({ storeId })) },
      },
      include: this.include,
    });
    await syncUserStoresForDeliverer(this.prisma, userId, data.storeIds);
    await this.audit.log(user, 'CREATE', 'Deliverer', created.id, {
      userId,
      storeIds: data.storeIds,
      defaultStoreId: data.defaultStoreId ?? data.storeIds[0],
    });
    return created;
  }

  private async createDelivererUser(
    user: AuthUser,
    data: {
      name?: string;
      email?: string;
      phone?: string;
      password?: string;
      storeIds: string[];
      cpf?: string | null;
      pis?: string | null;
      admittedAt?: string | null;
      jobTitle?: string | null;
      gender?: 'FEMALE' | 'MALE' | null;
    },
  ): Promise<string> {
    const email = data.email!;
    const existing = await this.prisma.user.findFirst({
      where: { organizationId: user.organizationId, email },
    });
    if (existing) {
      throw new ConflictException('Este e-mail já está cadastrado nesta rede.');
    }

    const passwordHash = await bcrypt.hash(data.password!, 10);
    const created = await this.prisma.user.create({
      data: {
        organizationId: user.organizationId,
        email,
        passwordHash,
        name: data.name!,
        phone: data.phone,
        cpf: data.cpf ?? undefined,
        pis: data.pis ?? undefined,
        admittedAt: data.admittedAt ? new Date(`${data.admittedAt}T12:00:00.000Z`) : undefined,
        jobTitle: data.jobTitle ?? undefined,
        gender: data.gender ?? undefined,
        role: 'DELIVERER',
        active: true,
        userStores: { create: data.storeIds.map((storeId) => ({ storeId })) },
      },
    });
    await this.audit.log(user, 'CREATE', 'User', created.id, { role: 'DELIVERER' });
    return created.id;
  }

  async update(user: AuthUser, id: string, input: unknown) {
    const data = updateDelivererSchema.parse(input);
    const canManage = canManageDeliverers(user.role);
    const canToggleAvailability = canToggleDelivererAvailability(user.role, user.permissions);

    if (!canManage && !canToggleAvailability) {
      throw new ForbiddenException('Sem permissão para alterar entregadores');
    }

    if (!canManage && canToggleAvailability) {
      const restricted =
        data.storeIds !== undefined
        || data.defaultStoreId !== undefined
        || data.active !== undefined
        || data.name !== undefined
        || data.email !== undefined
        || data.phone !== undefined
        || data.password !== undefined
        || data.cpf !== undefined
        || data.pis !== undefined
        || data.admittedAt !== undefined
        || data.jobTitle !== undefined
        || data.gender !== undefined;
      if (restricted) {
        throw new ForbiddenException('Atendentes só podem alterar a disponibilidade do entregador');
      }
      if (data.status === undefined) {
        throw new BadRequestException('Informe o status (disponível ou indisponível)');
      }
    }

    const deliverer = await this.prisma.deliverer.findUnique({
      where: { id },
      include: { stores: { include: { store: true } } },
    });
    if (
      !deliverer ||
      !deliverer.stores.some((s) => s.store.organizationId === user.organizationId)
    ) {
      throw new NotFoundException('Entregador não encontrado');
    }
    if (!canManage && canToggleAvailability) {
      assertSharedStoreAccess(
        user,
        deliverer.stores.map((s) => s.storeId),
      );
    } else {
      deliverer.stores.forEach((s) => assertStoreAccess(user, s.storeId));
    }

    if (data.storeIds) {
      data.storeIds.forEach((storeId) => assertStoreAccess(user, storeId));
      await this.assertStoresInOrg(user, data.storeIds);
    }

    const currentUser = await this.prisma.user.findUnique({ where: { id: deliverer.userId } });
    if (!currentUser) {
      throw new NotFoundException('Usuário do entregador não encontrado');
    }

    let normalizedEmail: string | undefined;
    if (data.email !== undefined) {
      normalizedEmail = data.email.trim().toLowerCase();
      if (normalizedEmail !== currentUser.email) {
        const existing = await this.prisma.user.findFirst({
          where: {
            organizationId: user.organizationId,
            email: normalizedEmail,
            NOT: { id: deliverer.userId },
          },
        });
        if (existing) {
          throw new ConflictException('Este e-mail já está cadastrado nesta rede.');
        }
      }
    }

    const passwordHash = data.password ? await bcrypt.hash(data.password, 10) : undefined;
    const hasUserUpdate =
      data.name !== undefined
      || normalizedEmail !== undefined
      || data.phone !== undefined
      || data.active !== undefined
      || passwordHash !== undefined
      || data.cpf !== undefined
      || data.pis !== undefined
      || data.admittedAt !== undefined
      || data.jobTitle !== undefined
      || data.gender !== undefined;

    const nextStatus =
      data.active === false
        ? 'OFFLINE'
        : data.active === true && !data.status
          ? 'AVAILABLE'
          : data.status;

    if (nextStatus === 'OFFLINE') {
      const allocatedRoutes = await this.prisma.delivery.count({
        where: {
          delivererId: id,
          status: { in: [DeliveryStatus.IN_PROGRESS, DeliveryStatus.PENDING] },
        },
      });
      if (allocatedRoutes > 0) {
        throw new BadRequestException(
          'Entregador com rota alocada não pode ficar indisponível. Conclua, reatribua ou cancele a entrega primeiro.',
        );
      }
    }

    const linkedStoreIds = data.storeIds ?? deliverer.stores.map((s) => s.storeId);
    let nextAvailableStoreId: string | null | undefined;

    if (nextStatus === 'OFFLINE') {
      nextAvailableStoreId = null;
    } else if (nextStatus === 'AVAILABLE' || nextStatus === 'ON_DELIVERY') {
      const candidate =
        (data.availableStoreId !== undefined ? data.availableStoreId : null)
        ?? (deliverer.availableStoreId && linkedStoreIds.includes(deliverer.availableStoreId)
          ? deliverer.availableStoreId
          : null)
        ?? (linkedStoreIds.length === 1 ? linkedStoreIds[0] : null);

      if (!candidate) {
        throw new BadRequestException(
          'Informe a unidade em que o entregador ficará disponível (availableStoreId).',
        );
      }
      if (!linkedStoreIds.includes(candidate)) {
        throw new BadRequestException('O entregador não está vinculado a essa unidade.');
      }
      if (!canManage) {
        assertStoreAccess(user, candidate);
      }
      nextAvailableStoreId = candidate;
    } else if (data.availableStoreId !== undefined) {
      if (data.availableStoreId && !linkedStoreIds.includes(data.availableStoreId)) {
        throw new BadRequestException('O entregador não está vinculado a essa unidade.');
      }
      nextAvailableStoreId = data.availableStoreId;
    } else if (data.storeIds && deliverer.availableStoreId && !linkedStoreIds.includes(deliverer.availableStoreId)) {
      nextAvailableStoreId = null;
    }

    let nextDefaultStoreId: string | undefined;
    if (data.defaultStoreId !== undefined) {
      if (!linkedStoreIds.includes(data.defaultStoreId)) {
        throw new BadRequestException(
          'A unidade padrão deve ser uma das unidades atendidas pelo entregador.',
        );
      }
      nextDefaultStoreId = data.defaultStoreId;
    } else if (data.storeIds) {
      if (deliverer.defaultStoreId && linkedStoreIds.includes(deliverer.defaultStoreId)) {
        nextDefaultStoreId = deliverer.defaultStoreId;
      } else {
        nextDefaultStoreId = linkedStoreIds[0];
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (hasUserUpdate) {
        await tx.user.update({
          where: { id: deliverer.userId },
          data: {
            ...(data.name !== undefined ? { name: data.name } : {}),
            ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
            ...(data.phone !== undefined ? { phone: data.phone || null } : {}),
            ...(data.active !== undefined ? { active: data.active } : {}),
            ...(passwordHash ? { passwordHash } : {}),
            ...(data.cpf !== undefined ? { cpf: data.cpf ?? null } : {}),
            ...(data.pis !== undefined ? { pis: data.pis ?? null } : {}),
            ...(data.admittedAt !== undefined
              ? {
                  admittedAt: data.admittedAt
                    ? new Date(`${data.admittedAt}T12:00:00.000Z`)
                    : null,
                }
              : {}),
            ...(data.jobTitle !== undefined ? { jobTitle: data.jobTitle ?? null } : {}),
            ...(data.gender !== undefined ? { gender: data.gender ?? null } : {}),
          },
        });
      }

      return tx.deliverer.update({
        where: { id },
        data: {
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(nextAvailableStoreId !== undefined
            ? { availableStoreId: nextAvailableStoreId }
            : {}),
          ...(nextDefaultStoreId !== undefined ? { defaultStoreId: nextDefaultStoreId } : {}),
          ...(nextStatus === 'OFFLINE'
            ? {
                lastLatitude: null,
                lastLongitude: null,
                lastAccuracy: null,
                lastSeenAt: null,
              }
            : {}),
          ...(data.active === false
            ? { expoPushToken: null, pushTokenUpdatedAt: null }
            : {}),
          ...(data.storeIds
            ? {
                stores: {
                  deleteMany: {},
                  create: data.storeIds.map((storeId) => ({ storeId })),
                },
              }
            : {}),
        },
        include: this.include,
      });
    });

    if (data.storeIds) {
      await syncUserStoresForDeliverer(this.prisma, deliverer.userId, data.storeIds);
    }

    if (nextDefaultStoreId && nextDefaultStoreId !== deliverer.defaultStoreId) {
      await this.prisma.workScheduleWeekly.updateMany({
        where: {
          userId: deliverer.userId,
          organizationId: user.organizationId,
        },
        data: { storeId: nextDefaultStoreId },
      });
    }

    if (data.active === false) {
      await this.prisma.workScheduleWeekly.updateMany({
        where: {
          userId: deliverer.userId,
          organizationId: user.organizationId,
        },
        data: { active: false },
      });
      await this.prisma.userSession.updateMany({
        where: { userId: deliverer.userId, revokedAt: null },
        data: {
          revokedAt: new Date(),
          revokeReason: 'revoked_by_admin',
        },
      });
    }

    await this.audit.log(user, 'UPDATE', 'Deliverer', id, {
      active: data.active,
      status: nextStatus,
      availableStoreId: nextAvailableStoreId,
      defaultStoreId: nextDefaultStoreId,
      name: data.name,
      email: normalizedEmail,
      phone: data.phone,
      passwordChanged: !!passwordHash,
    });

    return updated;
  }

  async remove(user: AuthUser, id: string) {
    if (!canManageDeliverers(user.role)) {
      throw new ForbiddenException('Sem permissão para excluir entregadores');
    }

    const deliverer = await this.prisma.deliverer.findUnique({
      where: { id },
      include: { stores: { include: { store: true } } },
    });
    if (
      !deliverer ||
      !deliverer.stores.some((s) => s.store.organizationId === user.organizationId)
    ) {
      throw new NotFoundException('Entregador não encontrado');
    }
    deliverer.stores.forEach((s) => assertStoreAccess(user, s.storeId));

    const activeRoutes = await this.prisma.delivery.count({
      where: {
        delivererId: id,
        status: { in: [DeliveryStatus.IN_PROGRESS, DeliveryStatus.PENDING] },
      },
    });
    if (activeRoutes > 0) {
      throw new BadRequestException(
        'Entregador com rota em andamento não pode ser excluído. Conclua, reatribua ou cancele a entrega primeiro.',
      );
    }

    const userId = deliverer.userId;

    await this.prisma.$transaction(async (tx) => {
      await tx.delivery.deleteMany({ where: { delivererId: id } });
      await tx.sale.updateMany({ where: { delivererId: id }, data: { delivererId: null } });
      await tx.sale.updateMany({
        where: { createdByDelivererId: id },
        data: { createdByDelivererId: null },
      });
      await tx.sale.updateMany({ where: { attendantId: userId }, data: { attendantId: null } });
      await tx.sale.updateMany({
        where: { backdateApprovedById: userId },
        data: { backdateApprovedById: null },
      });
      await tx.sale.updateMany({
        where: { mobileApprovedById: userId },
        data: { mobileApprovedById: null },
      });
      await tx.saleStatusLog.updateMany({ where: { userId }, data: { userId: null } });
      await tx.saleBackdateLog.updateMany({ where: { userId }, data: { userId: null } });
      await tx.saleMobileApprovalLog.updateMany({ where: { userId }, data: { userId: null } });
      await tx.stockMovement.updateMany({ where: { userId }, data: { userId: null } });
      await tx.auditLog.updateMany({ where: { userId }, data: { userId: null } });
      await tx.user.delete({ where: { id: userId } });
    });

    await this.audit.log(user, 'DELETE', 'Deliverer', id);
    return { ok: true };
  }

  async registerPushToken(user: AuthUser, input: unknown) {
    if (user.role !== 'DELIVERER') {
      throw new ForbiddenException('Apenas entregadores podem registrar push token');
    }

    const parsed = registerPushTokenSchema.safeParse(input);
    if (!parsed.success) {
      this.logger.warn(
        `Push token rejeitado (usuário ${user.id}): ${parsed.error.issues.map((i) => i.message).join('; ')}`,
      );
      throw new BadRequestException('Token Expo Push inválido');
    }

    const { token } = parsed.data;
    const deliverer = await this.prisma.deliverer.findUnique({ where: { userId: user.id } });
    if (!deliverer) throw new NotFoundException('Perfil de entregador não encontrado');

    const updated = await this.prisma.deliverer.update({
      where: { id: deliverer.id },
      data: { expoPushToken: token, pushTokenUpdatedAt: new Date() },
      select: { id: true, pushTokenUpdatedAt: true },
    });
    this.logger.log(`Push token registrado para entregador ${deliverer.id} (usuário ${user.id})`);
    return updated;
  }

  async clearPushToken(user: AuthUser) {
    if (user.role !== 'DELIVERER') {
      throw new ForbiddenException('Apenas entregadores podem remover push token');
    }

    const deliverer = await this.prisma.deliverer.findUnique({ where: { userId: user.id } });
    if (!deliverer) throw new NotFoundException('Perfil de entregador não encontrado');

    await this.prisma.deliverer.update({
      where: { id: deliverer.id },
      data: { expoPushToken: null, pushTokenUpdatedAt: null },
    });

    return { ok: true };
  }

  /** Garante que todas as lojas informadas pertencem à organização do usuário. */
  private async assertStoresInOrg(user: AuthUser, storeIds: string[]) {
    const count = await this.prisma.store.count({
      where: { id: { in: storeIds }, organizationId: user.organizationId },
    });
    if (count !== new Set(storeIds).size) {
      throw new NotFoundException('Uma ou mais unidades não foram encontradas.');
    }
  }
}
