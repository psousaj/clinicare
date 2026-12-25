import { createFileRoute } from '@tanstack/react-router';
import { ClinicSitePage } from '@/components/clinic-site/ClinicSiteEditor';

export const Route = createFileRoute('/_app/site-da-clinica')({ staticData: { access: 'clinic.manage' }, component: ClinicSitePage });
