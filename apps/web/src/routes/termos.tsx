import { TERMS_OF_USE } from '@clinicare/config/legal';
import { createFileRoute } from '@tanstack/react-router';
import { LegalPage } from '@/components/LegalPage';

export const Route = createFileRoute('/termos')({ component: () => <LegalPage document={TERMS_OF_USE} /> });
