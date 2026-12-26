/**
 * Agregador das rotas da 2.1 em diante. `app.ts` monta só este roteador: rota nova no encadeamento de lá estoura o
 * limite de tipos do TypeScript (TS2589).
 *
 * Um bloco acrescenta o seu item assim:
 * 1. cria `<item>-routes.ts` exportando um `Hono` com os caminhos completos (`/api/...` ou `/public/...`);
 * 2. monta aqui com `featureRoutes.route('/', <item>Routes);`, uma instrução por roteador, sem encadear;
 * 3. no mesmo commit, declara cada rota `/api/*` em `ROUTE_PERMISSIONS` (`permissions.ts`): sem a linha, a rota
 *    responde 403 e `permissions.test.ts` falha. A funcionalidade do plano se exige no handler (`requireEntitlement`).
 *
 * A guarda de permissão e o tratamento de erro de `app.ts` valem para estas rotas, então o roteador não define
 * `onError`. Elas entram depois das de `app.ts`: um `.use()` daqui não alcança rota que já responde lá.
 */
import { Hono } from 'hono';
import { anamnesisAlertRoutes } from './anamnesis-alert-routes';
import { clinicalNoteRoutes } from './clinical-note-routes';
import { managementReportRoutes } from './management-report-routes';
import { patientAttachmentRoutes } from './patient-attachment-routes';
import { patientRemovalRoutes } from './patient-removal-routes';
import { privacyRoutes } from './privacy-routes';
import { quoteRoutes } from './quote-routes';
import { receivableRoutes } from './receivable-routes';
import { receptionRoutes } from './reception-routes';
import { scheduleBlockRoutes } from './schedule-block-routes';
import { whatsappRoutes } from './whatsapp-routes';

export const featureRoutes = new Hono();
featureRoutes.route('/', patientRemovalRoutes);
featureRoutes.route('/', receptionRoutes);
featureRoutes.route('/', clinicalNoteRoutes);
featureRoutes.route('/', patientAttachmentRoutes);
featureRoutes.route('/', privacyRoutes);
featureRoutes.route('/', scheduleBlockRoutes);
featureRoutes.route('/', receivableRoutes);
featureRoutes.route('/', quoteRoutes);
featureRoutes.route('/', managementReportRoutes);
featureRoutes.route('/', whatsappRoutes);
featureRoutes.route('/', anamnesisAlertRoutes);
