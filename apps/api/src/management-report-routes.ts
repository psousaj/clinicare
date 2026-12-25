/** Rota do relatório gerencial (spec 2.1 E). O plano (`finance.reports`) e o `no-store` são de `/api/finance/*`, em `app.ts`. */
import { Hono } from 'hono';
import { clinicSession } from './auth-routes';
import { getManagementReport } from './management-report';

export const managementReportRoutes = new Hono();

managementReportRoutes.get('/api/finance/management-report', async (c) => c.json(await getManagementReport(clinicSession(c).tenantId, c.req.query('month'))));
