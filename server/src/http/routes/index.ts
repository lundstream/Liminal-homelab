import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { targetRoutes } from './targets';
import { inventoryRoutes } from './inventory';
import { stateRoutes } from './state';
import { findingRoutes } from './findings';
import { ringRoutes } from './rings';
import { jobRoutes } from './jobs';
import { notifyRoutes } from './notify';
import { settingsRoutes } from './settings';
import { moduleRoutes } from './modules';
import { scheduleRoutes } from './schedules';
import { scriptRoutes } from './scripts';
import { backupRoutes } from './backups';
import { portalRoutes } from './portals';
import { channelRoutes } from './channels';
import { certificateRoutes } from './certificates';
import { installedRoutes } from './installed';
import { machineRoutes } from './machines';
import { planRoutes } from './plan';
import { selfUpdateRoutes } from './self-update';

export type RoutePlugin = (app: FastifyInstance, ctx: AppContext) => void | Promise<void>;

/** Every authenticated API route module, registered in this order. */
export const apiRoutes: RoutePlugin[] = [targetRoutes, inventoryRoutes, stateRoutes, findingRoutes, ringRoutes, jobRoutes, notifyRoutes, settingsRoutes, moduleRoutes, scheduleRoutes, scriptRoutes, backupRoutes, portalRoutes, channelRoutes, certificateRoutes, installedRoutes, machineRoutes, planRoutes, selfUpdateRoutes];
